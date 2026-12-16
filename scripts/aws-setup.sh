#!/usr/bin/env bash
# Creates the AWS resources the API needs and prints the .env values.
#   - Cognito user pool (email as username, password min 8) + app client without a secret
#   - S3 bucket for pizza images: versioned, public read on pizzas/* only
#   - IAM policy with exactly the permissions the app uses (attach it to the app's role/user)
# Re-running reuses resources that already exist (looked up by name).
# Needs: AWS CLI v2 with credentials (aws configure). Usage: AWS_REGION=eu-central-1 scripts/aws-setup.sh
set -euo pipefail

REGION="${AWS_REGION:-eu-central-1}"
PREFIX="${PREFIX:-pizza}"
POOL_NAME="$PREFIX-users"
CLIENT_NAME="$PREFIX-api"
POLICY_NAME="$PREFIX-api-policy"
aws() { command aws --region "$REGION" --output text "$@"; }

ACCOUNT_ID=$(aws sts get-caller-identity --query Account)
BUCKET="${BUCKET:-$PREFIX-media-$ACCOUNT_ID-$REGION}" # bucket names are global

echo "Account $ACCOUNT_ID, region $REGION" >&2

# --- Cognito user pool ---------------------------------------------------------------------
POOL_ID=$(aws cognito-idp list-user-pools --max-results 60 \
  --query "UserPools[?Name=='$POOL_NAME'].Id | [0]")
if [ "$POOL_ID" = "None" ] || [ -z "$POOL_ID" ]; then
  POOL_ID=$(aws cognito-idp create-user-pool --pool-name "$POOL_NAME" \
    --username-attributes email \
    --policies 'PasswordPolicy={MinimumLength=8,RequireUppercase=false,RequireLowercase=false,RequireNumbers=false,RequireSymbols=false}' \
    --admin-create-user-config AllowAdminCreateUserOnly=true \
    --account-recovery-setting 'RecoveryMechanisms=[{Priority=1,Name=verified_email}]' \
    --query UserPool.Id)
  echo "Created user pool $POOL_ID" >&2
else
  echo "User pool $POOL_ID already exists" >&2
fi

CLIENT_ID=$(aws cognito-idp list-user-pool-clients --user-pool-id "$POOL_ID" --max-results 60 \
  --query "UserPoolClients[?ClientName=='$CLIENT_NAME'].ClientId | [0]")
if [ "$CLIENT_ID" = "None" ] || [ -z "$CLIENT_ID" ]; then
  CLIENT_ID=$(aws cognito-idp create-user-pool-client --user-pool-id "$POOL_ID" \
    --client-name "$CLIENT_NAME" --no-generate-secret \
    --explicit-auth-flows ALLOW_USER_PASSWORD_AUTH ALLOW_REFRESH_TOKEN_AUTH \
    --access-token-validity 15 --id-token-validity 15 --refresh-token-validity 7 \
    --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days \
    --prevent-user-existence-errors ENABLED \
    --query UserPoolClient.ClientId)
  echo "Created app client $CLIENT_ID" >&2
else
  echo "App client $CLIENT_ID already exists" >&2
fi

# --- S3 bucket -----------------------------------------------------------------------------
if aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  echo "Bucket $BUCKET already exists" >&2
else
  if [ "$REGION" = "us-east-1" ]; then
    aws s3api create-bucket --bucket "$BUCKET" >/dev/null
  else
    aws s3api create-bucket --bucket "$BUCKET" \
      --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
  fi
  echo "Created bucket $BUCKET" >&2
fi
aws s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled
# Allow a public bucket policy (and nothing else public: ACLs stay blocked).
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=false,RestrictPublicBuckets=false
aws s3api put-bucket-policy --bucket "$BUCKET" --policy "{
  \"Version\": \"2012-10-17\",
  \"Statement\": [{
    \"Sid\": \"PublicReadPizzaImages\",
    \"Effect\": \"Allow\",
    \"Principal\": \"*\",
    \"Action\": \"s3:GetObject\",
    \"Resource\": \"arn:aws:s3:::$BUCKET/pizzas/*\"
  }]
}"

# --- IAM policy for the app ------------------------------------------------------------------
POLICY_DOC="{
  \"Version\": \"2012-10-17\",
  \"Statement\": [
    {
      \"Effect\": \"Allow\",
      \"Action\": [
        \"cognito-idp:AdminGetUser\",
        \"cognito-idp:AdminCreateUser\",
        \"cognito-idp:AdminSetUserPassword\",
        \"cognito-idp:AdminDeleteUser\"
      ],
      \"Resource\": \"arn:aws:cognito-idp:$REGION:$ACCOUNT_ID:userpool/$POOL_ID\"
    },
    {
      \"Effect\": \"Allow\",
      \"Action\": [\"s3:PutObject\", \"s3:DeleteObject\"],
      \"Resource\": \"arn:aws:s3:::$BUCKET/pizzas/*\"
    }
  ]
}"
POLICY_ARN="arn:aws:iam::$ACCOUNT_ID:policy/$POLICY_NAME"
if aws iam get-policy --policy-arn "$POLICY_ARN" >/dev/null 2>&1; then
  echo "IAM policy $POLICY_NAME already exists (not changed)" >&2
else
  aws iam create-policy --policy-name "$POLICY_NAME" --policy-document "$POLICY_DOC" >/dev/null
  echo "Created IAM policy $POLICY_ARN: attach it to the app's IAM role or user" >&2
fi

# --- .env values -----------------------------------------------------------------------------
cat <<EOF

# Put these into .env (and remove AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY when an IAM role is used)
AWS_REGION=$REGION
AWS_S3_MEDIA_BUCKET=$BUCKET
AWS_S3_ENDPOINT=
AWS_S3_FORCE_PATH_STYLE=false
AWS_S3_PUBLIC_URL=https://$BUCKET.s3.$REGION.amazonaws.com
AWS_COGNITO_USER_POOL_ID=$POOL_ID
AWS_COGNITO_CLIENT_ID=$CLIENT_ID
AWS_COGNITO_ENDPOINT=
AWS_COGNITO_ISSUER=
EOF
