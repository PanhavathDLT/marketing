import { z } from 'zod';
import dotenv from 'dotenv';

// In production (Railway) env vars are injected directly — dotenv is a no-op.
// In local dev, tsx --env-file=.env.dev loads vars before this runs.
dotenv.config({ override: false });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('1h'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  BCRYPT_SALT_ROUNDS: z.coerce.number().default(12),

  // LOS integration
  LOS_JWKS_URI: z.string().url().default('https://api.los.delightech.asia/api/v1/guest/.well-known/jwks.json'),
  LOS_ISSUER: z.string().default('los-backend'),
  LOS_CUSTOMER_AUDIENCE: z.string().default('luyleun'),
  // Storage
  STORAGE_DRIVER: z.enum(['local', 'cloudinary', 'db', 's3']).default('db'),
  APP_URL: z.string().url().default('http://localhost:3000'),

  // Comma-separated browser origins allowed to call the API (e.g. the admin dashboard).
  // Unset → all origins allowed (local dev). Mobile/server clients are not affected by CORS.
  CORS_ORIGINS: z
    .string()
    .optional()
    .transform((v) => v?.split(',').map((o) => o.trim()).filter(Boolean)),

  // Cloudinary (required only when STORAGE_DRIVER=cloudinary)
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),

  // S3-compatible (Neon Object Storage) — required when STORAGE_DRIVER=s3
  AWS_ENDPOINT_URL_S3: z.string().url().optional(),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_REGION: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
