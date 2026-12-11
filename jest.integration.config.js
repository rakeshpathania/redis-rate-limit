/** Integration tests against a real Redis (REDIS_URL, default redis://localhost:6379). */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test/integration'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  setupFiles: ['reflect-metadata'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  testTimeout: 20000,
};
