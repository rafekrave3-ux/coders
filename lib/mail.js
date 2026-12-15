// Coders (كودرز) — password-reset email via Resend (plain fetch, no SDK).
//
// The reset email is written in Arabic ONLY — Coders writes to its users
// in Arabic (subject + body, no English, no bilingual version). The
// on-site screens stay bilingual as usual (ar + en via i18n.js).
//
// The key comes from the RESEND_API_KEY env var only — never hardcoded,
// never logged. RESEND_API_BASE is overridable so tests can point it at
// a local stub instead of Resend (same pattern as GEMINI_API_BASE).
// The reset link is never returned by any API response (see app.js):
// it only ever leaves the server inside this email.
const DEFAULT_BASE = 'https://api.resend.com';
const DEFAULT_FROM = 'كودرز <no-reply@codersapp.site>';
function fromAddress(env = process.env) { return env.RESEND_FROM || DEFAULT_FROM; }

export function mailConfigured(env = process.env) {
  return !!env.RESEND_API_KEY;
}

// The exact Arabic email text. Keep it Arabic-only: after removing the
// reset URL, the subject and body must contain no Latin letters
// (asserted in test/test-password-reset.js).
export function passwordResetEmail({ resetUrl }) {
  const subject = 'إعادة تعيين كلمة السر في كودرز';
  const text =
    'أهلاً بك،\n' +
    '\n' +
    'وصلنا طلب لإعادة تعيين كلمة السر الخاصة بحسابك في كودرز. لإنشاء كلمة سر جديدة، اضغط على الرابط التالي:\n' +
    '\n' +
    resetUrl + '\n' +
    '\n' +
    'الرابط صالح لمدة 30 دقيقة فقط، ويمكن استخدامه مرة واحدة.\n' +
    '\n' +
    'إذا لم تطلب إعادة تعيين كلمة السر، تجاهل هذه الرسالة — لن يتغير أي شيء في حسابك.\n' +
    '\n' +
    'فريق كودرز';
  const html =
    '<div dir="rtl" lang="ar" style="font-family:Tahoma,Arial,sans-serif;line-height:1.8;color:#222">' +
    '<p>أهلاً بك،</p>' +
    '<p>وصلنا طلب لإعادة تعيين كلمة السر الخاصة بحسابك في كودرز. لإنشاء كلمة سر جديدة، اضغط على الرابط التالي:</p>' +
    '<p><a href="' + resetUrl + '" style="display:inline-block;background:#1d9bf0;color:#fff;padding:10px 22px;border-radius:8px;text-decoration:none">إعادة تعيين كلمة السر</a></p>' +
    '<p>الرابط صالح لمدة 30 دقيقة فقط، ويمكن استخدامه مرة واحدة.</p>' +
    '<p>إذا لم تطلب إعادة تعيين كلمة السر، تجاهل هذه الرسالة — لن يتغير أي شيء في حسابك.</p>' +
    '<p>فريق كودرز</p>' +
    '</div>';
  return { subject, text, html };
}

async function sendEmail({ to, subject, text, html, headers }, env = process.env, fetchFn = fetch) {
  const key = env.RESEND_API_KEY;
  if (!key) {
    const e = new Error('email is not configured');
    e.status = 503;
    throw e;
  }
  const base = String(env.RESEND_API_BASE || DEFAULT_BASE).replace(/\/+$/, '');
  let res;
  try {
    res = await fetchFn(`${base}/emails`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: fromAddress(env), to: [to], subject, text, html, ...(headers ? { headers } : {}) }),
    });
  } catch (e) {
    const err = new Error('failed to send email');
    err.status = 502;
    throw err;
  }
  if (!res.ok) {
    const err = new Error('failed to send email');
    err.status = 502;
    throw err;
  }
  return true;
}

export async function sendPasswordResetEmail({ to, resetUrl }, env = process.env, fetchFn = fetch) {
  const { subject, text, html } = passwordResetEmail({ resetUrl });
  try {
    return await sendEmail({ to, subject, text, html }, env, fetchFn);
  } catch (e) {
    // Keep the old error wording for the reset flow's callers/logs.
    if (e.message === 'failed to send email') { const err = new Error('failed to send reset email'); err.status = 502; throw err; }
    throw e;
  }
}

// The change-password code email: Arabic ONLY, like the reset email.
// The 6-digit code is prominent; the code itself contains no Latin
// letters, so the subject + body (code stripped) must contain none
// either (asserted in test/test-profile-edit.js).
export function passwordChangeCodeEmail({ code }) {
  const subject = 'رمز تغيير كلمة السر في كودرز';
  const text =
    'أهلاً بك،\n' +
    '\n' +
    'وصلنا طلب لتغيير كلمة السر الخاصة بحسابك في كودرز. رمز التأكيد هو:\n' +
    '\n' +
    code + '\n' +
    '\n' +
    'الرمز صالح لمدة 10 دقائق فقط، ويمكن استخدامه مرة واحدة.\n' +
    '\n' +
    'إذا لم تطلب تغيير كلمة السر، تجاهل هذه الرسالة — لن يتغير أي شيء في حسابك.\n' +
    '\n' +
    'فريق كودرز';
  const html =
    '<div dir="rtl" lang="ar" style="font-family:Tahoma,Arial,sans-serif;line-height:1.8;color:#222">' +
    '<p>أهلاً بك،</p>' +
    '<p>وصلنا طلب لتغيير كلمة السر الخاصة بحسابك في كودرز. رمز التأكيد هو:</p>' +
    '<p style="font-size:32px;letter-spacing:8px;font-weight:bold;text-align:center">' + code + '</p>' +
    '<p>الرمز صالح لمدة 10 دقائق فقط، ويمكن استخدامه مرة واحدة.</p>' +
    '<p>إذا لم تطلب تغيير كلمة السر، تجاهل هذه الرسالة — لن يتغير أي شيء في حسابك.</p>' +
    '<p>فريق كودرز</p>' +
    '</div>';
  return { subject, text, html };
}

export async function sendPasswordChangeCodeEmail({ to, code }, env = process.env, fetchFn = fetch) {
  const { subject, text, html } = passwordChangeCodeEmail({ code });
  return sendEmail({ to, subject, text, html }, env, fetchFn);
}

// Reminder email for absent users (not seen for 3+ days, at most once
// every 3 days — enforced by the cron endpoint in app.js). Arabic only,
// from «كودرز» (RESEND_FROM), with a one-click unsubscribe link + headers.
export function reminderEmail({ name, siteUrl, unsubscribeUrl }) {
  const subject = 'وحشتنا في كودرز — تعالى شوف الجديد';
  const hello = name ? 'أهلاً ' + name + '،' : 'أهلاً بك،';
  const text =
    hello + '\n\n' +
    'بقالك كام يوم ما دخلتش كودرز، وفيه جديد مستنيك: منشورات ودروس وناس من مجتمع المبرمجين العرب.\n\n' +
    'افتح كودرز من هنا:\n' + siteUrl + '\n\n' +
    'مستنيينك،\nفريق كودرز\n\n' +
    'لو مش عايز توصلك رسائل التذكير دي تاني، اضغط رابط إلغاء الاشتراك:\n' + unsubscribeUrl;
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html =
    '<div dir="rtl" lang="ar" style="font-family:Tahoma,Arial,sans-serif;line-height:1.8;color:#222">' +
    '<p>' + esc(hello) + '</p>' +
    '<p>بقالك كام يوم ما دخلتش <b>كودرز</b>، وفيه جديد مستنيك: منشورات ودروس وناس من مجتمع المبرمجين العرب.</p>' +
    '<p><a href="' + esc(siteUrl) + '" style="display:inline-block;background:#1d9bf0;color:#fff;padding:10px 22px;border-radius:8px;text-decoration:none">افتح كودرز</a></p>' +
    '<p>مستنيينك،<br>فريق كودرز</p>' +
    '<p style="font-size:12px;color:#888">لو مش عايز توصلك رسائل التذكير دي تاني، <a href="' + esc(unsubscribeUrl) + '">اضغط هنا لإلغاء الاشتراك</a>.</p>' +
    '</div>';
  return { subject, text, html };
}

export async function sendReminderEmail({ to, name, siteUrl, unsubscribeUrl }, env = process.env, fetchFn = fetch) {
  const { subject, text, html } = reminderEmail({ name, siteUrl, unsubscribeUrl });
  return sendEmail({
    to, subject, text, html,
    headers: {
      'List-Unsubscribe': '<' + unsubscribeUrl + '>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  }, env, fetchFn);
}
