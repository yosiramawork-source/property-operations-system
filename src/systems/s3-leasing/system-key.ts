/** S3's key in `tenant_systems.system_key` and `workflow_runs.system_key`. */
export const S3_SYSTEM_KEY = 's3-leasing';

/** The event one email to the leasing address becomes at intake (design §2). */
export const S3_EVENT_TYPE = 'leasing.inquiry.received';

/** Suffix of `events.external_id`: S1 uses the bare Message-ID (design §2). */
export const S3_EXTERNAL_ID_SUFFIX = '#leasing';
