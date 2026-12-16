#!/bin/sh
# Creates the S3 bucket in the local emulator (moto keeps everything in memory, so this runs
# on every `docker compose up`), with public read on pizzas/* like in AWS
# (see scripts/aws-setup.sh).
set -e
BUCKET="${AWS_S3_MEDIA_BUCKET:-pizza-media}"
if aws --endpoint-url "$S3_ENDPOINT" s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  echo "Bucket $BUCKET already exists"
else
  aws --endpoint-url "$S3_ENDPOINT" s3api create-bucket --bucket "$BUCKET" \
    --create-bucket-configuration "LocationConstraint=$AWS_DEFAULT_REGION"
  echo "Bucket $BUCKET created"
fi
aws --endpoint-url "$S3_ENDPOINT" s3api put-bucket-policy --bucket "$BUCKET" --policy "{
  \"Version\": \"2012-10-17\",
  \"Statement\": [{
    \"Sid\": \"PublicReadPizzaImages\",
    \"Effect\": \"Allow\",
    \"Principal\": \"*\",
    \"Action\": \"s3:GetObject\",
    \"Resource\": \"arn:aws:s3:::$BUCKET/pizzas/*\"
  }]
}"
echo "Public read on $BUCKET/pizzas/*"
