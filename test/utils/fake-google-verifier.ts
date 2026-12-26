import { UnauthorizedException } from '@nestjs/common';
import { GoogleProfile, GoogleTokenVerifier } from '@/modules/auth/google/google-token-verifier';

// Tests register "tokens" and the profile Google would return for them; anything else is a bad token.
export class FakeGoogleVerifier implements GoogleTokenVerifier {
  private readonly tokens = new Map<string, GoogleProfile>();

  issue(profile: Partial<GoogleProfile> & { sub: string }): string {
    // JWT-shaped (three base64url parts), so it passes @IsJWT() like a real ID token would.
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${part({ alg: 'none' })}.${part({ sub: profile.sub, n: this.tokens.size })}.c2ln`;
    this.tokens.set(token, {
      email: null,
      emailVerified: false,
      givenName: 'Anna',
      familyName: 'Google',
      ...profile,
    });
    return token;
  }

  reset(): void {
    this.tokens.clear();
  }

  verify(idToken: string): Promise<GoogleProfile> {
    const profile = this.tokens.get(idToken);
    if (!profile) {
      return Promise.reject(new UnauthorizedException('Invalid Google token'));
    }
    return Promise.resolve(profile);
  }
}
