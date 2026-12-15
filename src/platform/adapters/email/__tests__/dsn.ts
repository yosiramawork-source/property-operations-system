/**
 * Raw bounces for tests, in the shapes of three real mail servers: Gmail (the
 * returned email as `message/rfc822`), Postfix (only its headers, folded
 * lines) and Exchange (no returned email; the original is named in a header).
 */
export type Bounce = {
  style?: 'gmail' | 'postfix' | 'exchange';
  /** The Message-ID of the email that bounced, with or without brackets. */
  messageId: string;
  recipient: string;
  action?: 'failed' | 'delayed';
  /** Message-IDs of earlier emails in the thread, which did arrive. */
  earlier?: string[];
};

const bracketed = (id: string): string => (id.startsWith('<') ? id : `<${id}>`);

export function bounceEml(input: Bounce): Buffer {
  const style = input.style ?? 'gmail';
  const action = input.action ?? 'failed';
  const id = bracketed(input.messageId);
  const status = action === 'failed' ? '5.1.1' : '4.4.1';
  const diagnostic = action === 'failed' ? '550-5.1.1 The email account that you tried to reach does\r\n not exist' : '451 4.4.1 no answer from host';
  const thread = [...(input.earlier ?? []).map(bracketed), id].join('\r\n ');
  const headers = [
    `From: ${style === 'gmail' ? 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>' : style === 'postfix' ? 'MAILER-DAEMON@mx.example.net (Mail Delivery System)' : 'Microsoft Outlook <postmaster@contoso.example>'}`,
    'To: maintenance@example.com',
    `Subject: ${action === 'failed' ? 'Delivery Status Notification (Failure)' : 'Delivery Status Notification (Delay)'}`,
    `Message-ID: <dsn.${style}.${action}@mx.example.net>`,
    'Date: Tue, 15 Dec 2026 03:00:00 +0000',
    ...(style === 'postfix' ? [] : [`In-Reply-To: ${id}`, `References: ${thread}`]),
    ...(style === 'gmail' ? [`X-Failed-Recipients: ${input.recipient}`] : []),
    'Auto-Submitted: auto-replied',
    'MIME-Version: 1.0',
    'Content-Type: multipart/report; boundary="b1"; report-type=delivery-status',
  ];
  const report = [
    'Reporting-MTA: dns; mx.example.net',
    ...(style === 'gmail' ? [`X-Original-Message-ID: ${id}`] : []),
    'Arrival-Date: Tue, 15 Dec 2026 02:59:00 +0000',
    '',
    `Final-Recipient: rfc822; ${input.recipient}`,
    ...(style === 'postfix' ? [`Original-Recipient: rfc822;${input.recipient}`] : []),
    `Action: ${action}`,
    `Status: ${status}`,
    `Diagnostic-Code: smtp; ${diagnostic}`,
  ];
  const original = [
    'From: maintenance@example.com',
    `To: ${input.recipient}`,
    'Subject: We received your request',
    `Message-ID:`,
    ` ${id}`,
    ...((input.earlier ?? []).length > 0 ? [`In-Reply-To: ${bracketed(input.earlier![0]!)}`] : []),
  ];
  const returned =
    style === 'gmail' ? ['--b1', 'Content-Type: message/rfc822', '', ...original, 'Content-Type: text/plain', '', 'Thank you for your request.', '']
    : style === 'postfix' ? ['--b1', 'Content-Description: Undelivered Message Headers', 'Content-Type: text/rfc822-headers', '', ...original, '']
    : [];
  return Buffer.from(
    [
      ...headers,
      '',
      '--b1',
      'Content-Type: text/plain; charset=utf-8',
      '',
      `Your message to ${input.recipient} could not be delivered.`,
      '',
      '--b1',
      'Content-Type: message/delivery-status',
      '',
      ...report,
      '',
      ...returned,
      '--b1--',
      '',
    ].join('\r\n'),
  );
}
