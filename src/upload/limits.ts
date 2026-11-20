export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 64 * 1024;
export const PDF_WORKER_TIMEOUT_MS = 4000;
export const PDF_WORKER_RESOURCE_LIMITS = {
  maxOldGenerationSizeMb: 128,
  maxYoungGenerationSizeMb: 32,
  stackSizeMb: 4,
};

export const UPLOAD_ERROR_STATUS = {
  INVALID_FILE_TYPE: 415,
  FILE_TOO_LARGE: 413,
  UNREADABLE_FILE: 422,
  CONSENT_REQUIRED: 400,
} as const;

export type UploadErrorCode = keyof typeof UPLOAD_ERROR_STATUS;
