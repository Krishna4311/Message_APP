# ADR 001 — Browser content envelope v1

Status: local interoperability prototype, pending browser and security validation.

Room UUID `00000000-0000-4000-8000-000000000001` is fixed by the database migration. Recovery code format is `MG1.<unpadded base64url 32 bytes>.<unpadded base64url first 4 bytes SHA-256(secret)>`. The checksum catches transcription errors. Authenticity requires an authorized key-check record encrypted by the correct key.

HKDF-SHA-256 salt is UTF-8 `MESSAGE_GRID/room/v1/<room UUID>`. The info label is UTF-8 `MESSAGE_GRID/aes-gcm/<purpose>/key/1`, where purpose is `text`, `audio`, or `check`. Output is a nonextractable 256-bit AES-GCM key. Encryption uses a fresh 12-byte random IV and a 128-bit tag. Ciphertext includes the tag. Transport encodes ciphertext and IV as unpadded base64url.

AAD is UTF-8 of compact JSON array `["MESSAGE_GRID",1,1,roomId,messageId,senderId,kind,purpose]` with lower-case canonical UUID strings. `kind` is text or audio for message content. Audio metadata is encrypted with the text key and purpose `text`, whereas voice bytes use the audio key and purpose `audio`. The authenticated metadata binds the asset ID, MIME format, duration, and byte count. The check record uses nil message and sender UUIDs, kind `check`, purpose `check`, and fixed plaintext `MESSAGE_GRID/key-check/v1`. A new browser must verify the existing check before storing keys.

Legacy import must reproduce these byte encodings exactly. Ciphertext and context are immutable after commit. Server-assigned time and sequence are excluded from client AAD. Future versions require an explicit compatibility implementation and coordinated key distribution.
