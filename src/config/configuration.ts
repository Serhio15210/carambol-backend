// Единственное место, где приложение читает process.env.
// Остальной код получает настройки через ConfigService: config.get('jwt.secret').

export type AppConfig = {
  app: {
    nodeEnv: string;
    port: number;
    // Browser origins allowed to call the API (CORS): the Nuxt site, the Tauri app. Empty: none.
    corsOrigins: string[];
  };
  database: {
    url: string;
  };
  redis: {
    // Only data we can afford to lose lives here: counters, cache, revoked tokens.
    url: string;
  };
  jwt: {
    secret: string;
    accessExpiresIn: string;
    refreshExpiresInDays: number;
  };
  scheduler: {
    // false switches the background jobs off (the e2e tests do that: a cron tick in the middle of a
    // test would change its data).
    enabled: boolean;
  };
  mail: {
    // Development: Mailpit from docker compose. Production: the SMTP address of a real provider.
    smtpUrl: string;
    from: string;
    // The page of the frontend that reads ?token=... and calls POST /auth/password-reset/confirm.
    passwordResetUrl: string;
    // The page of the frontend that reads ?token=... and calls POST /auth/verify-email.
    emailVerifyUrl: string;
  };
  google: {
    // OAuth client ID from Google Cloud Console (lesson 25). Empty: "Sign in with Google" answers 503.
    clientId: string;
  };
  stripe: {
    // Both are empty until the developer fills them in .env: the app starts anyway, only paying needs them.
    secretKey: string;
    webhookSecret: string;
    // shortcut: one currency for the whole app; make it a club setting when clubs in other countries appear.
    currency: string;
    // How long a pending booking waits for the payment before the cron job cancels it.
    paymentWindowMinutes: number;
    // Where the Stripe Checkout page sends the customer back (success or "back" button).
    // shortcut: one placeholder page; point it at the real frontend when there is one.
    checkoutReturnUrl: string;
  };
  storage: {
    // AWS S3 for photos and videos (lesson 26). All empty: the app starts, only uploads answer 503.
    // The keys belong to an IAM user that may touch this one bucket only, never to the root account.
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
  };
};

export const configuration = (): AppConfig => ({
  app: {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: Number(process.env.PORT ?? 3000),
    corsOrigins: (process.env.CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  },
  database: {
    url: process.env.DATABASE_URL ?? '',
  },
  redis: {
    url: process.env.REDIS_URL ?? 'redis://localhost:6379',
  },
  jwt: {
    secret: process.env.JWT_SECRET ?? '',
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
    refreshExpiresInDays: Number(process.env.JWT_REFRESH_EXPIRES_IN_DAYS ?? 30),
  },
  scheduler: {
    enabled: process.env.SCHEDULER_ENABLED !== 'false',
  },
  mail: {
    smtpUrl: process.env.SMTP_URL ?? 'smtp://localhost:1025',
    from: process.env.MAIL_FROM ?? 'Carambol <no-reply@carambol.local>',
    passwordResetUrl: process.env.PASSWORD_RESET_URL ?? 'http://localhost:5173/reset-password',
    emailVerifyUrl: process.env.EMAIL_VERIFY_URL ?? 'http://localhost:5173/verify-email',
  },
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID ?? '',
  },
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY ?? '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
    currency: 'usd',
    paymentWindowMinutes: Number(process.env.PAYMENT_WINDOW_MINUTES ?? 15),
    checkoutReturnUrl: process.env.CHECKOUT_RETURN_URL ?? 'https://example.com/membership',
  },
  storage: {
    region: process.env.AWS_REGION ?? '',
    bucket: process.env.AWS_S3_BUCKET ?? '',
    accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? '',
  },
});
