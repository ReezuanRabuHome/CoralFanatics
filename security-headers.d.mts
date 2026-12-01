/** Types for security-headers.mjs (plain JS so the build scripts can import it too). */
export declare const contentSecurityPolicy: string;
export declare const securityHeaders: { key: string; value: string }[];
export declare const isIndexable: (raw: string | undefined) => boolean;
export declare const privateRobotsHeader: { key: string; value: string };
