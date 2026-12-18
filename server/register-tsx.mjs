// Use an in-memory transform cache so local commands work with read-only temp directories.
process.env.TSX_DISABLE_CACHE ??= '1';
await import('tsx');
