import { KeyRound, Mail, ShieldUser } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { SocialAuthProvider } from '../../core/auth'

type Method = SocialAuthProvider | 'password' | 'smtp'

export function AuthMethodIcon({ method, className }: { method: Method; className?: string }) {
  if (method === 'password') return <KeyRound className={cn('size-4', className)} aria-hidden="true" />
  if (method === 'smtp') return <Mail className={cn('size-4', className)} aria-hidden="true" />
  if (method === 'oidc') return <ShieldUser className={cn('size-4', className)} aria-hidden="true" />
  if (method === 'apple') return <AppleIcon className={className} />
  if (method === 'google') return <GoogleIcon className={className} />
  return <DiscordIcon className={className} />
}

/** Apple's guidelines ask for the logo in black or white, so it takes the text colour. */
function AppleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn('size-4', className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"
      />
    </svg>
  )
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn('size-4', className)} aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.31v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.09Z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.94-6.16-4.54H2.18v2.84A11 11 0 0 0 12 23Z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09A6.6 6.6 0 0 1 5.49 12c0-.72.12-1.42.35-2.09V7.07H2.18A11 11 0 0 0 1 12c0 1.77.42 3.44 1.18 4.93l3.66-2.84Z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15A10.54 10.54 0 0 0 12 1 11 11 0 0 0 2.18 7.07l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38Z"
      />
    </svg>
  )
}

function DiscordIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 48" className={cn('size-4', className)} aria-hidden="true">
      <path
        fill="#5865F2"
        d="M40.575 0c-.619 1.099-1.174 2.235-1.68 3.397a48.81 48.81 0 0 0-14.497 0A30.7 30.7 0 0 0 22.719 0 48.57 48.57 0 0 0 9.648 4.028C1.39 16.265-.846 28.186.266 39.943A51.4 51.4 0 0 0 16.29 47.987a32.6 32.6 0 0 0 3.436-5.531 31.5 31.5 0 0 1-5.405-2.576c.455-.328.897-.67 1.326-.998 10.14 4.774 21.885 4.774 32.038 0 .429.354.871.695 1.326.998a31.4 31.4 0 0 1-5.418 2.589 32.7 32.7 0 0 0 3.435 5.531 51.3 51.3 0 0 0 16.025-8.032c1.314-13.638-2.247-25.459-9.408-35.927A48.6 48.6 0 0 0 40.588.025L40.575 0ZM21.14 32.707c-3.119 0-5.708-2.829-5.708-6.327 0-3.498 2.488-6.339 5.696-6.339 3.207 0 5.758 2.854 5.707 6.339-.05 3.486-2.513 6.327-5.695 6.327Zm21.039 0c-3.132 0-5.696-2.829-5.696-6.327 0-3.498 2.488-6.339 5.696-6.339 3.207 0 5.746 2.854 5.695 6.339-.05 3.486-2.513 6.327-5.695 6.327Z"
      />
    </svg>
  )
}
