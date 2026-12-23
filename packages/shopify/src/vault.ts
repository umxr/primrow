import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
/** The first byte of each encrypted value. A new key or a new algorithm gets a new number. */
const VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface Vault {
  encrypt(text: string, owner: string): Buffer;
  /** Throws when the key or the owner is not the one that encrypted the value. */
  decrypt(value: Buffer, owner: string): string;
}

export function createVault(key: Uint8Array): Vault {
  return {
    encrypt(text, owner) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, nonce).setAAD(Buffer.from(owner));
      const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return Buffer.concat([Buffer.of(VERSION), nonce, cipher.getAuthTag(), encrypted]);
    },

    decrypt(value, owner) {
      if (value[0] !== VERSION) throw new Error(`Encrypted value of unknown version ${value[0]}`);
      const tagStart = 1 + NONCE_BYTES;
      const textStart = tagStart + TAG_BYTES;
      const decipher = createDecipheriv(ALGORITHM, key, value.subarray(1, tagStart), {
        authTagLength: TAG_BYTES,
      })
        .setAAD(Buffer.from(owner))
        .setAuthTag(value.subarray(tagStart, textStart));
      return decipher.update(value.subarray(textStart), undefined, "utf8") + decipher.final("utf8");
    },
  };
}
