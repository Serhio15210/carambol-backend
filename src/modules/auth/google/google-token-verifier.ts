// What we need from a Google ID token (lesson 25). Behind an interface, like PaymentGateway (lesson 19):
// tests swap in a fake, nothing in them talks to Google.
export type GoogleProfile = {
  sub: string;
  email: string | null;
  // true only when Google is the authority for this address (see GoogleAuthLibraryVerifier).
  emailVerified: boolean;
  givenName: string | null;
  familyName: string | null;
};

export interface GoogleTokenVerifier {
  // A bad, expired or foreign token -> UnauthorizedException (401).
  verify(idToken: string): Promise<GoogleProfile>;
}

export const GOOGLE_TOKEN_VERIFIER = Symbol('GOOGLE_TOKEN_VERIFIER');
