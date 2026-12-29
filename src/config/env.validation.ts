// Проверка переменных окружения при старте.
// Если чего-то не хватает, приложение сразу падает с понятной ошибкой,
// а не через час на первом запросе, которому понадобилась эта настройка.

type RawEnv = Record<string, unknown>;

const REQUIRED_KEYS = ['DATABASE_URL', 'JWT_SECRET'];

export const validateEnv = (env: RawEnv): RawEnv => {
  for (const key of REQUIRED_KEYS) {
    const value = env[key];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`Environment variable ${key} is required`);
    }
  }

  const refreshDays = Number(env.JWT_REFRESH_EXPIRES_IN_DAYS ?? 30);
  if (!Number.isInteger(refreshDays) || refreshDays < 1) {
    throw new Error('JWT_REFRESH_EXPIRES_IN_DAYS must be a positive integer');
  }

  // A typo like "False" would silently keep the jobs ON, so only the two exact words are accepted.
  const scheduler = env.SCHEDULER_ENABLED;
  if (scheduler !== undefined && scheduler !== 'true' && scheduler !== 'false') {
    throw new Error('SCHEDULER_ENABLED must be "true" or "false"');
  }

  const secretKey = env.STRIPE_SECRET_KEY;
  if (secretKey !== undefined && secretKey !== '') {
    if (typeof secretKey !== 'string' || !secretKey.startsWith('sk_')) {
      throw new Error('STRIPE_SECRET_KEY must be a Stripe secret key (starts with sk_)');
    }
    // A live key outside production would charge REAL money from a developer machine.
    if (secretKey.startsWith('sk_live_') && env.NODE_ENV !== 'production') {
      throw new Error('A live Stripe key (sk_live_) is allowed only when NODE_ENV=production');
    }
  }
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
  if (webhookSecret !== undefined && webhookSecret !== '') {
    if (typeof webhookSecret !== 'string' || !webhookSecret.startsWith('whsec_')) {
      throw new Error(
        'STRIPE_WEBHOOK_SECRET must be a webhook signing secret (starts with whsec_)',
      );
    }
  }
  const paymentWindow = Number(env.PAYMENT_WINDOW_MINUTES ?? 15);
  if (!Number.isInteger(paymentWindow) || paymentWindow < 1) {
    throw new Error('PAYMENT_WINDOW_MINUTES must be a positive integer');
  }

  // The client ID ends with .apps.googleusercontent.com; the client SECRET (GOCSPX-...) is a common mix-up.
  const googleClientId = env.GOOGLE_CLIENT_ID;
  if (googleClientId !== undefined && googleClientId !== '') {
    if (
      typeof googleClientId !== 'string' ||
      !googleClientId.endsWith('.apps.googleusercontent.com')
    ) {
      throw new Error(
        'GOOGLE_CLIENT_ID must be an OAuth client ID (ends with .apps.googleusercontent.com)',
      );
    }
  }

  // AWS: an access key ID is AKIA + 16 characters; a secret key or an account number pasted by mistake fails here.
  const awsKeyId = env.AWS_ACCESS_KEY_ID;
  if (awsKeyId !== undefined && awsKeyId !== '') {
    if (typeof awsKeyId !== 'string' || !/^AKIA[A-Z0-9]{16}$/.test(awsKeyId)) {
      throw new Error('AWS_ACCESS_KEY_ID must be an IAM access key ID (AKIA + 16 characters)');
    }
  }
  // The region of the bucket: presigned URLs are signed for it, a wrong one makes S3 refuse every URL.
  const awsRegion = env.AWS_REGION;
  if (awsRegion !== undefined && awsRegion !== '') {
    if (typeof awsRegion !== 'string' || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(awsRegion)) {
      throw new Error('AWS_REGION must be a region code like eu-north-1');
    }
  }
  // CORS compares origins character by character: a slash, a path or upper case would silently match
  // nothing. Parse, rebuild scheme://host[:port], compare with the raw entry (url.origin is "null" for tauri:).
  const origins = env.CORS_ORIGINS;
  if (origins !== undefined && origins !== '') {
    if (typeof origins !== 'string') {
      throw new Error('CORS_ORIGINS must be a comma-separated string of origins');
    }
    const originList = origins
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean); // the same split as configuration.ts: a trailing comma is not an error
    for (const origin of originList) {
      try {
        const url = new URL(origin);
        if (origin !== `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}`) {
          throw new Error();
        }
      } catch {
        throw new Error(
          `CORS_ORIGINS contains an invalid origin. Each origin must be a valid URL.`,
        );
      }
    }
  }

  return env;
};
