// A slug alone is ambiguous between accounts and between Git hosting services.
export const repositoryKey=r=>JSON.stringify([r.provider,r.host,r.accountId,r.repository]);
