import { randomBytes } from 'crypto';
import bcrypt from 'bcrypt';
import { sql } from '@/lib/db';
import { canSignupWithEmail } from '@/lib/access-control';
import { normalizeZambianPhone, isValidZambianPhone } from '@/lib/phone';
import { StellarService } from '@/lib/stellar';
import { storeEncryptedWalletSecret } from '@/lib/signer';
import { hashWhatsAppPin } from '@/lib/whatsapp-pin';
import { deserializeWalletVaultBackup, serializeWalletVaultBackup } from '@/lib/wallet-backup-server';
import { decryptWalletVaultBackup, encryptWalletVaultBackup } from '@/lib/whatsapp-vault';
import { autoClaimPendingForUser } from '@/lib/phone-pay';
import { toWhatsAppRecipient } from '@/lib/whatsapp';

export async function createWhatsAppUser(opts: {
    phone: string;
    fullName: string;
    email: string;
    pin: string;
}): Promise<{ userId: string; walletPublic: string; claimed: number }> {
    const email = opts.email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('Enter a valid email address.');
    }
    const access = await canSignupWithEmail(email);
    if (!access.allowed) {
        throw new Error(
            'Stepay is in closed beta. Use the email from your invite, or join the waitlist at https://stepay.pro.'
        );
    }

    const existingEmail = await sql`
        SELECT id FROM users WHERE lower(trim(email)) = lower(${email}) LIMIT 1
    `;
    if (existingEmail.length) {
        throw new Error('An account with this email already exists. Message *menu* if this is your WhatsApp number.');
    }

    const phoneNorm = isValidZambianPhone(opts.phone)
        ? normalizeZambianPhone(opts.phone)
        : toWhatsAppRecipient(opts.phone);
    const existingPhone = await sql`
        SELECT id FROM users
        WHERE phone_normalized = ${phoneNorm}
           OR regexp_replace(coalesce(phone_number, ''), '\\D', '', 'g') = ${phoneNorm}
        LIMIT 1
    `;
    if (existingPhone.length) {
        throw new Error('This WhatsApp number is already linked to a Stepay account.');
    }

    const pair = StellarService.generateAccount();
    const pinHash = await hashWhatsAppPin(opts.pin);
    const passwordHash = await bcrypt.hash(randomBytes(18).toString('base64url'), 10);
    const vault = encryptWalletVaultBackup(pair.secretKey, opts.pin);

    const inserted = await sql`
        INSERT INTO users (
            email, phone_number, phone_normalized, pin_hash, password_hash,
            full_name, wallet_public, wallet_secret, wallet_secret_enc,
            wallet_backup_enc, wallet_backup_enabled, country_code,
            terms_accepted_at, whatsapp_pin_hash
        ) VALUES (
            ${email},
            ${phoneNorm},
            ${phoneNorm},
            ${'whatsapp-pin'},
            ${passwordHash},
            ${opts.fullName.trim().slice(0, 80)},
            ${pair.publicKey},
            NULL,
            NULL,
            ${serializeWalletVaultBackup(vault)},
            true,
            'ZM',
            NOW(),
            ${pinHash}
        )
        RETURNING id
    `;
    const userId = String((inserted[0] as { id: string }).id);
    try {
        await storeEncryptedWalletSecret(userId, pair.secretKey);
    } catch (err) {
        await sql`DELETE FROM users WHERE id = ${userId}`;
        throw err;
    }

    if (access.invite) {
        await sql`
            UPDATE invites
            SET status = 'accepted', accepted_at = NOW(), accepted_user_id = ${userId}
            WHERE id = ${access.invite.id} AND status = 'pending'
        `;
        await sql`UPDATE users SET invite_id = ${access.invite.id} WHERE id = ${userId}`;
    }

    await sql`DELETE FROM signup_verifications WHERE lower(trim(email)) = lower(${email})`;

    let claimed = 0;
    try {
        claimed = await autoClaimPendingForUser(userId);
    } catch {
        claimed = 0;
    }

    return { userId, walletPublic: pair.publicKey, claimed };
}

export async function enableWhatsAppSigningWithPassword(userId: string, password: string): Promise<void> {
    const rows = await sql`
        SELECT wallet_public, wallet_secret, wallet_secret_enc, wallet_backup_enc, password_hash
        FROM users WHERE id = ${userId} LIMIT 1
    `;
    const user = rows[0] as
        | {
              wallet_public: string;
              wallet_secret?: string | null;
              wallet_secret_enc?: string | null;
              wallet_backup_enc?: string | null;
              password_hash?: string | null;
          }
        | undefined;
    if (!user) throw new Error('Account not found.');

    if (user.wallet_secret_enc?.trim() || user.wallet_secret?.trim()) {
        return;
    }

    if (user.password_hash) {
        const match = await bcrypt.compare(password, user.password_hash);
        if (!match) throw new Error('That password did not match your Stepay account.');
    }

    const vault = deserializeWalletVaultBackup(user.wallet_backup_enc);
    if (!vault) {
        throw new Error(
            'This wallet only lives in your browser. Open https://stepay.pro, enable cloud backup, then return here and send *pin*.'
        );
    }

    const secret = decryptWalletVaultBackup(vault, password);
    await storeEncryptedWalletSecret(userId, secret);
}

export async function userCanWhatsAppSign(userId: string): Promise<boolean> {
    const rows = await sql`
        SELECT wallet_secret, wallet_secret_enc FROM users WHERE id = ${userId} LIMIT 1
    `;
    const user = rows[0] as { wallet_secret?: string | null; wallet_secret_enc?: string | null } | undefined;
    return Boolean(user?.wallet_secret_enc?.trim() || user?.wallet_secret?.trim());
}

export async function userHasCloudBackup(userId: string): Promise<boolean> {
    const rows = await sql`SELECT wallet_backup_enc FROM users WHERE id = ${userId} LIMIT 1`;
    const raw = (rows[0] as { wallet_backup_enc?: string | null } | undefined)?.wallet_backup_enc;
    return Boolean(raw?.trim());
}
