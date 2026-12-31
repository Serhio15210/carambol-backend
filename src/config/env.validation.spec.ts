import { validateEnv } from './env.validation';

const base = { DATABASE_URL: 'postgresql://x', JWT_SECRET: 'secret' };

describe('validateEnv: payments', () => {
  it('the app starts without any Stripe settings (only paying needs them)', () => {
    expect(() => validateEnv(base)).not.toThrow();
    expect(() =>
      validateEnv({ ...base, STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '' }),
    ).not.toThrow();
  });

  it('accepts test keys', () => {
    expect(() =>
      validateEnv({
        ...base,
        STRIPE_SECRET_KEY: 'sk_test_abc',
        STRIPE_WEBHOOK_SECRET: 'whsec_abc',
      }),
    ).not.toThrow();
  });

  it('refuses a value that is not a Stripe key (a publishable pk_ key pasted by mistake)', () => {
    expect(() => validateEnv({ ...base, STRIPE_SECRET_KEY: 'pk_test_abc' })).toThrow('sk_');
    expect(() => validateEnv({ ...base, STRIPE_WEBHOOK_SECRET: 'abc' })).toThrow('whsec_');
  });

  it('refuses a LIVE key outside production: it would charge real money from a laptop', () => {
    expect(() => validateEnv({ ...base, STRIPE_SECRET_KEY: 'sk_live_abc' })).toThrow('sk_live_');
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'development', STRIPE_SECRET_KEY: 'sk_live_abc' }),
    ).toThrow('sk_live_');
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk_live_abc' }),
    ).not.toThrow();
  });

  it('the payment window must be a positive whole number of minutes', () => {
    expect(() => validateEnv({ ...base, PAYMENT_WINDOW_MINUTES: '15' })).not.toThrow();
    expect(() => validateEnv({ ...base, PAYMENT_WINDOW_MINUTES: '0' })).toThrow(
      'PAYMENT_WINDOW_MINUTES',
    );
    expect(() => validateEnv({ ...base, PAYMENT_WINDOW_MINUTES: '1.5' })).toThrow(
      'PAYMENT_WINDOW_MINUTES',
    );
    expect(() => validateEnv({ ...base, PAYMENT_WINDOW_MINUTES: 'soon' })).toThrow(
      'PAYMENT_WINDOW_MINUTES',
    );
  });

  it('GOOGLE_CLIENT_ID: empty is fine, a client id passes, a client SECRET is refused (lesson 25)', () => {
    expect(() => validateEnv({ ...base, GOOGLE_CLIENT_ID: '' })).not.toThrow();
    expect(() =>
      validateEnv({ ...base, GOOGLE_CLIENT_ID: '123-abc.apps.googleusercontent.com' }),
    ).not.toThrow();
    expect(() => validateEnv({ ...base, GOOGLE_CLIENT_ID: 'GOCSPX-not-an-id' })).toThrow(
      /GOOGLE_CLIENT_ID/,
    );
  });

  it('AWS: empty is fine, a key ID and a region code pass, a pasted secret or region name is refused', () => {
    expect(() => validateEnv({ ...base, AWS_ACCESS_KEY_ID: '', AWS_REGION: '' })).not.toThrow();
    expect(() =>
      validateEnv({ ...base, AWS_ACCESS_KEY_ID: 'AKIAABCDEFGHIJKLMNOP', AWS_REGION: 'eu-north-1' }),
    ).not.toThrow();
    // 40 characters with a slash: this is what a SECRET access key looks like
    expect(() =>
      validateEnv({ ...base, AWS_ACCESS_KEY_ID: 'abcd/EFGHijklMNOPqrstUVWXyz0123456789abcd' }),
    ).toThrow(/AWS_ACCESS_KEY_ID/);
    expect(() => validateEnv({ ...base, AWS_REGION: 'Stockholm' })).toThrow(/AWS_REGION/);
  });
});

describe('validateEnv: CORS_ORIGINS', () => {
  it('may be empty or missing: then no browser site is allowed', () => {
    expect(() => validateEnv(base)).not.toThrow();
    expect(() => validateEnv({ ...base, CORS_ORIGINS: '' })).not.toThrow();
  });

  it('accepts exact origins, spaces around commas and the Tauri schemes', () => {
    expect(() =>
      validateEnv({
        ...base,
        CORS_ORIGINS:
          'http://localhost:5173, https://admin.carambol.com ,http://tauri.localhost,tauri://localhost',
      }),
    ).not.toThrow();
  });

  it.each([
    ['*', 'a wildcard would allow every site'],
    ['null', 'sandboxed iframes and file:// pages send Origin: null, any site can produce it'],
    ['http://localhost:5173/', 'a trailing slash: a browser never sends one, nothing would match'],
    ['https://admin.carambol.com/app', 'a path is not part of an origin'],
    ['localhost:5173', 'no scheme'],
    ['HTTP://LOCALHOST:5173', 'a browser sends it in lower case, nothing would match'],
    ['http://localhost:5173,https://evil.example/', 'one bad entry in the list is enough'],
  ])('refuses %j (%s)', (value) => {
    expect(() => validateEnv({ ...base, CORS_ORIGINS: value })).toThrow('CORS_ORIGINS');
  });
});
