import { CleanUpload } from "./upload/prepareUpload";

export type CredentialPair = { key: string; value: string };

export type GeneratedTemplate = {
  documentType: string;
  template: string;
  stylesheet: string;
  credentialSubject: Record<string, CredentialPair>;
  context: Record<string, unknown>;
  fields: Array<{ id: string; label: string; name: string; group: string; type: string; confidence?: number }>;
};

export type AiResult =
  | { ok: true; output: GeneratedTemplate; costUsd?: number }
  | { ok: false; called: false; code: "SERVICE_DOWN" | "CREDIT_EXHAUSTED" }
  | { ok: false; called: true; code: "AI_TIMEOUT" | "AI_INVALID_OUTPUT" | "NOT_A_DOCUMENT"; costUsd?: number };

/** Reads one document. The model id comes from OPENROUTER_MODEL. */
export interface AiClient {
  generate(file: CleanUpload): Promise<AiResult>;
}
