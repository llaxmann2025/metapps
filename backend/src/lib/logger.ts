import winston from 'winston';

// ─────────────────────────────────────────────────────────────────────────────
// Logger
// Structured JSON logging for production. Pretty printing for development.
// Outputs to stdout for ingestion by CloudWatch / Azure Monitor / ELK.
// ─────────────────────────────────────────────────────────────────────────────

const level = process.env.LOG_LEVEL ?? 'info';
const format = process.env.LOG_FORMAT ?? 'json';

export const logger = winston.createLogger({
  level,
  format:
    format === 'pretty'
      ? winston.format.combine(
          winston.format.colorize(),
          winston.format.timestamp({ format: 'HH:mm:ss' }),
          winston.format.printf(({ timestamp, level, message, ...meta }) => {
            const metaStr = Object.keys(meta).length ? `\n  ${JSON.stringify(meta, null, 2)}` : '';
            return `${timestamp} ${level}: ${message}${metaStr}`;
          })
        )
      : winston.format.combine(
          winston.format.timestamp(),
          winston.format.errors({ stack: true }),
          winston.format.json()
        ),
  transports: [new winston.transports.Console()],
});

// Request-scoped logger with request_id
export function requestLogger(requestId: string) {
  return logger.child({ request_id: requestId });
}
