module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/test', '<rootDir>/src'],
  testMatch: ['**/*.test.ts'],
  moduleNameMapper: {
    '@lib/(.*)': '<rootDir>/src/lib/$1',
    '@modules/(.*)': '<rootDir>/src/modules/$1',
    '@api/(.*)': '<rootDir>/src/api/$1',
  },
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts'],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov'],
  setupFilesAfterFramework: [],
  testTimeout: 30000,
};
