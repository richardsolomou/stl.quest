import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'
import { e2eContainer, e2eDataRoot } from './environment'

const execFileAsync = promisify(execFile)

/**
 * Connects a Shopify store the way the connect dialog stores one, without reaching Shopify: its credentials encrypted with
 * the deployment's key, in the workspace the owner last opened, and no webhook to remove on disconnect.
 */
export async function seedShopifyConnection(shop: string, clientSecret: string) {
  const id = crypto.randomUUID()
  const stored = JSON.stringify({ clientId: 'e2e-client-id', clientSecret })
  const script = [
    "const crypto=require('node:crypto');const fs=require('node:fs');const path=require('node:path');const {DatabaseSync}=require('node:sqlite')",
    'const [dataDir,id,shop,stored]=process.argv.slice(1)',
    "const keyFile=path.join(dataDir,'integration-secrets.key')",
    'const configured=process.env.INTEGRATIONS_ENCRYPTION_KEY?.trim()',
    "if(!configured&&!fs.existsSync(keyFile))fs.writeFileSync(keyFile,crypto.randomBytes(32),{mode:0o600,flag:'wx'})",
    "const key=configured?Buffer.from(configured,'base64url'):fs.readFileSync(keyFile)",
    "const iv=crypto.randomBytes(12);const cipher=crypto.createCipheriv('aes-256-gcm',key,iv)",
    "const ciphertext=Buffer.concat([cipher.update(stored,'utf8'),cipher.final()])",
    "const credentials=JSON.stringify({version:1,iv:iv.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),ciphertext:ciphertext.toString('base64url')})",
    "const db=new DatabaseSync(path.join(dataDir,'stlquest.sqlite'));db.exec('PRAGMA busy_timeout=5000')",
    // Other specs may leave more workspaces behind; the page shows the one the owner's latest session has open.
    "const workspace=db.prepare('SELECT s.activeOrganizationId AS id FROM session s JOIN user u ON u.id=s.userId WHERE u.email=? AND s.activeOrganizationId IS NOT NULL ORDER BY s.updatedAt DESC LIMIT 1').get('owner@example.com')",
    "if(!workspace)throw new Error('the owner has no open workspace')",
    "db.prepare('INSERT INTO store_connections (workspace_id,id,provider,shop,credentials_json,created_at) VALUES (?,?,?,?,?,?)').run(workspace.id,id,'shopify',shop,credentials,Date.now())",
  ].join(';')
  const args = ['-e', script, path.join(e2eDataRoot, 'data'), id, shop, stored]
  if (process.env.PLAYWRIGHT_DEV_SERVER || process.env.PLAYWRIGHT_FAST_SERVER) await execFileAsync('node', args)
  else await execFileAsync('docker', ['exec', e2eContainer('main'), 'node', ...args])
  return id
}
