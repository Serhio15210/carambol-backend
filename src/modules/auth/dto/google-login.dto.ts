import { IsJWT } from 'class-validator';

export class GoogleLoginDto {
  // The ID token the "Sign in with Google" button gave the frontend (a JWT signed by Google).
  @IsJWT()
  idToken: string;
}
