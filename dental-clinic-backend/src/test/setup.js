/**
 * Vitest test setup
 * Loads environment variables for tests
 */

import { config } from 'dotenv';

// Load .env file for tests
config();

// Ensure we're in test mode
process.env.NODE_ENV = 'test';

// TX-04b: The register-clinic route is rate-limited (default 5/hour/IP).
// The TX-04 and TX-04b test files register many clinics from the single test
// IP (127.0.0.1), so raise the limit for the whole suite. The dedicated
// rate-limit test in tx04b.settings.test.js builds its own app instance with
// a low limit to verify the 429 behaviour.
process.env.REGISTER_CLINIC_RATE_MAX = '1000';
