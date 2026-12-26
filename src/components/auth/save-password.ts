type PasswordCredentialConstructor = new (data: { id: string; password: string }) => Credential;

/**
 * Offers a password that just worked to the browser's password manager, which asks the person and then fills it on the
 * sign-in page. Only Chromium browsers have this API; the others make the same offer themselves from the form's
 * `autocomplete` attributes. The app keeps no copy.
 */
export function offerToSavePassword(id: string, password: string) {
  const PasswordCredential = (window as unknown as { PasswordCredential?: PasswordCredentialConstructor }).PasswordCredential;
  if (!PasswordCredential || !navigator.credentials) return;
  try {
    navigator.credentials.store(new PasswordCredential({ id, password })).catch(() => undefined);
  } catch {
    // Blocked by the browser or its policy: signing in is not affected.
  }
}
