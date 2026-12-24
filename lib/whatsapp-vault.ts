import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'crypto';
import { Keypair } from '@stellar/stellar-sdk';
import type { WalletVaultBackup } from '@/lib/wallet-backup-server';

const PBKDF2_ITERATIONS = 120_000;

function b64(buf: string): Buffer {
    return Buffer.from(buf, 'base64');
}

/** Decrypt a browser vault backup (PBKDF2 + AES-GCM) with the account password. */
export function decryptWalletVaultBackup(vault: WalletVaultBackup, password: string): string {
    const salt = b64(vault.salt);
    const iv = b64(vault.iv);
    const packed = b64(vault.ciphertext);
    if (packed.length < 17) {
        throw new Error('Invalid wallet backup.');
    }
    const key = pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256');
    const tag = packed.subarray(packed.length - 16);
    const data = packed.subarray(0, packed.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const secret = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    const publicKey = Keypair.fromSecret(secret).publicKey();
    if (publicKey !== vault.publicKey) {
        throw new Error('Wallet backup does not match this account.');
    }
    return secret;
}

export function encryptWalletVaultBackup(secret: string, password: string): WalletVaultBackup {
    const publicKey = Keypair.fromSecret(secret).publicKey();
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256');
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    return {
        publicKey,
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        ciphertext: encrypted.toString('base64'),
    };
}
