#!/usr/bin/env bash
# Deletes everything scripts/aws-setup.sh created: the bucket (all object versions), the
# app client and user pool (with all users), and the IAM policy (detached first).
# Usage: AWS_REGION=eu-central-1 scripts/aws-teardown.sh   (same PREFIX / BUCKET as for setup)
set -euo pipefail

REGION="${AWS_REGION:-eu-central-1}"
PREFIX="${PREFIX:-pizza}"
POOL_NAME="$PREFIX-users"
POLICY_NAME="$PREFIX-api-policy"
aws() { command aws --region "$REGION" --output text "$@"; }

ACCOUNT_ID=$(aws sts get-caller-identity --query Account)
BUCKET="${BUCKET:-$PREFIX-media-$ACCOUNT_ID-$REGION}"

read -r -p "Delete bucket $BUCKET, user pool $POOL_NAME and policy $POLICY_NAME in $ACCOUNT_ID? [y/N] " answer
[ "$answer" = "y" ] || { echo "Aborted"; exit 1; }

# --- S3: delete every object version and delete marker, then the bucket ----------------------
if aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  while :; do
    objects=$(command aws --region "$REGION" s3api list-object-versions --bucket "$BUCKET" \
      --max-items 1000 --output json \
      --query '{Objects: [Versions[].{Key: Key, VersionId: VersionId}, DeleteMarkers[].{Key: Key, VersionId: VersionId}][]}')
    if grep -q '"Key"' <<<"$objects"; then
      command aws --region "$REGION" s3api delete-objects --bucket "$BUCKET" \
        --delete "$objects" >/dev/null
    else
      break
    fi
  done
  aws s3api delete-bucket --bucket "$BUCKET"
  echo "Deleted bucket $BUCKET"
fi

# --- Cognito ------------------------------------------------------------------------------------
POOL_ID=$(aws cognito-idp list-user-pools --max-results 60 \
  --query "UserPools[?Name=='$POOL_NAME'].Id | [0]")
if [ "$POOL_ID" != "None" ] && [ -n "$POOL_ID" ]; then
  aws cognito-idp delete-user-pool --user-pool-id "$POOL_ID" # also deletes clients and users
  echo "Deleted user pool $POOL_ID"
fi

# --- IAM ------------------------------------------------------------------------------------------
POLICY_ARN="arn:aws:iam::$ACCOUNT_ID:policy/$POLICY_NAME"
if aws iam get-policy --policy-arn "$POLICY_ARN" >/dev/null 2>&1; then
  for role in $(aws iam list-entities-for-policy --policy-arn "$POLICY_ARN" --query 'PolicyRoles[].RoleName'); do
    aws iam detach-role-policy --role-name "$role" --policy-arn "$POLICY_ARN"
  done
  for user in $(aws iam list-entities-for-policy --policy-arn "$POLICY_ARN" --query 'PolicyUsers[].UserName'); do
    aws iam detach-user-policy --user-name "$user" --policy-arn "$POLICY_ARN"
  done
  aws iam delete-policy --policy-arn "$POLICY_ARN"
  echo "Deleted IAM policy $POLICY_ARN"
fi
