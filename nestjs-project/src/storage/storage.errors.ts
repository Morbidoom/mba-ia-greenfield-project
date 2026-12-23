import { S3ServiceException } from '@aws-sdk/client-s3';

/** True when `err` is an S3 service error whose `name` is one of `names`. */
export function isS3ErrorNamed(err: unknown, ...names: string[]): boolean {
  return err instanceof S3ServiceException && names.includes(err.name);
}
