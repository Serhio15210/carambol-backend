import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client } from 'google-auth-library';
import { GoogleProfile, GoogleTokenVerifier } from './google-token-verifier';

// The real check (docs: "Verify the Google ID token on your server side"): verifyIdToken checks the
// signature with Google's public keys, aud (our client id), exp and iss.
@Injectable()
export class GoogleAuthLibraryVerifier implements GoogleTokenVerifier {
  private readonly client = new OAuth2Client();

  constructor(private readonly config: ConfigService) {}

  async verify(idToken: string): Promise<GoogleProfile> {
    const clientId = this.config.get<string>('google.clientId');
    if (!clientId) {
      throw new ServiceUnavailableException('Sign in with Google is not configured');
    }
    let payload;
    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience: clientId });
      payload = ticket.getPayload();
    } catch {
      throw new UnauthorizedException('Invalid Google token');
    }
    if (!payload?.sub) {
      throw new UnauthorizedException('Invalid Google token');
    }
    const email = payload.email?.toLowerCase() ?? null;
    return {
      sub: payload.sub,
      email,
      // Google's rule: it is authoritative for an address that ends in @gmail.com, or when
      // email_verified is true and hd (a Workspace domain) is set. Other addresses: not proven by Google.
      emailVerified:
        payload.email_verified === true &&
        !!email &&
        (email.endsWith('@gmail.com') || !!payload.hd),
      givenName: payload.given_name ?? null,
      familyName: payload.family_name ?? null,
    };
  }
}
