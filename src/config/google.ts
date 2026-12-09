// Vite embeds these installed-app client settings when building the frontend.
// Per Google Installed/Desktop App OAuth (RFC 8252 §8.5), `VITE_GOOGLE_DESKTOP_CLIENT_SECRET`
// is a non-confidential client identifier; authorization is protected by PKCE and loopback redirect.
export const GOOGLE_CLIENT = {
  desktopClientId: import.meta.env.VITE_GOOGLE_DESKTOP_CLIENT_ID ?? '',
  desktopClientSecret: import.meta.env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET ?? '',
  webClientId: import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID ?? '',
};
