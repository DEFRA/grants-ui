#!/bin/bash
set -euo pipefail

# SFD document upload proof of concept (compose.sfd.yml).
# Mirrors fcp-sfd-object-processor's own floci/init.sh: CDP Uploader quarantine bucket and
# queues (with the mock virus scanner), the object processor's destination bucket, and the
# SNS topics it publishes document upload and audit events to.

export AWS_REGION=eu-west-2
export AWS_DEFAULT_REGION=eu-west-2
export AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test

ENDPOINT="--endpoint-url=http://localhost:4566"
ACCOUNT_ID=000000000000

echo "SFD object processor Floci startup"

# CDP Uploader
aws $ENDPOINT s3 mb s3://cdp-uploader-quarantine || true
aws $ENDPOINT sqs create-queue --queue-name cdp-clamav-results >/dev/null
aws $ENDPOINT sqs create-queue --queue-name cdp-uploader-download-requests >/dev/null
aws $ENDPOINT sqs create-queue --queue-name cdp-uploader-scan-results-callback.fifo \
  --attributes '{"FifoQueue":"true","ContentBasedDeduplication":"true"}' >/dev/null

# Mock virus scanner: CDP Uploader listens on this queue when MOCK_VIRUS_SCAN_ENABLED=true
aws $ENDPOINT sqs create-queue --queue-name mock-clamav >/dev/null
aws $ENDPOINT s3api put-bucket-notification-configuration \
  --bucket cdp-uploader-quarantine \
  --notification-configuration "{\"QueueConfigurations\":[{\"QueueArn\":\"arn:aws:sqs:${AWS_REGION}:${ACCOUNT_ID}:mock-clamav\",\"Events\":[\"s3:ObjectCreated:*\"]}]}"

# Object processor destination bucket
aws $ENDPOINT s3 mb s3://fcp-sfd-object-processor-bucket || true

# Document upload events (consumed by fcp-sfd-crm in SFD) and audit events
aws $ENDPOINT sns create-topic --name fcp_sfd_object_processor_events >/dev/null
aws $ENDPOINT sns create-topic --name fcp_audit_fcp_sfd_object_processor >/dev/null
aws $ENDPOINT sqs create-queue --queue-name fcp_sfd_crm_requests >/dev/null
aws $ENDPOINT sqs create-queue --queue-name fcp_sfd_audit_events >/dev/null
aws $ENDPOINT sns subscribe \
  --topic-arn "arn:aws:sns:${AWS_REGION}:${ACCOUNT_ID}:fcp_sfd_object_processor_events" \
  --protocol sqs \
  --notification-endpoint "arn:aws:sqs:${AWS_REGION}:${ACCOUNT_ID}:fcp_sfd_crm_requests" >/dev/null
aws $ENDPOINT sns subscribe \
  --topic-arn "arn:aws:sns:${AWS_REGION}:${ACCOUNT_ID}:fcp_audit_fcp_sfd_object_processor" \
  --protocol sqs \
  --notification-endpoint "arn:aws:sqs:${AWS_REGION}:${ACCOUNT_ID}:fcp_sfd_audit_events" >/dev/null

echo "SFD object processor resources created"
