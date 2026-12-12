import winston from 'winston';

const scrubber = winston.format((info: any) => {
    const sensitiveKeys = [
        'zernioUserToken', 'content', 'prompt', 'audioData', 'imageDatas', 'purchaseToken',
        'confirmToken', 'transactionToken', 'fcmToken', 'sosAudioUrl', 'sosImageUrl',
        'email', 'phoneNumber', 'distressSignature'
    ];

    // Scrubbing specific known-sensitive keys doesn't meaningfully harm
    // debugging (unlike dropping the whole object would), so this applies
    // at every log level, error included — a prior per-level bypass here
    // meant object-shaped error logs were never redacted at all.
    if (typeof info.message === 'object') {
        const scrubbed = { ...info.message };
        sensitiveKeys.forEach(key => {
            if (scrubbed[key]) scrubbed[key] = '[REDACTED]';
        });
        info.message = scrubbed;
    } else if (typeof info.message === 'string') {
        // Simple string scrubbing (optional)
    }

    return info;
});

const logger = winston.createLogger({
    level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
    format: winston.format.combine(
        winston.format.timestamp(),
        scrubber(),
        winston.format.json()
    ),
    transports: [
        new winston.transports.Console()
    ],
});

export default logger;
