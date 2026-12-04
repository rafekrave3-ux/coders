// Coders (كودرز) — seed data.
//
// Runs once, only when the users table is empty (first boot). Mirrors the
// artifact's bootstrap: the official @coders account plus a small seeded
// developer community with a few text/code/poll posts, so a fresh install
// never opens on an empty feed.
//
// Seed accounts use @coders.local emails on purpose: sign-in requires a
// real @gmail.com address, so seeds are content-only and cannot sign in.
// The first real human account to sign in becomes the admin (unless
// ADMIN_EMAIL matches another account — see app.js).
export const SEED_USERS = [
  {
    name: 'كودرز', handle: 'coders', email: 'team@coders.local',
    bio: 'الحساب الرسمي لمنصة كودرز — مجتمع المطورين العرب.',
    location: 'القاهرة', website: 'https://codersapp.site',
    verified: true, is_admin: true, onboarded: true, discoverable_by_email: false,
    auth_provider: 'email', password_hash: null,
  },
  {
    name: 'سارة أحمد', handle: 'sara_dev', email: 'sara@coders.local',
    bio: 'مطورة واجهات — React و TypeScript.', location: 'القاهرة',
    verified: false, is_admin: false, onboarded: true, discoverable_by_email: true,
    auth_provider: 'email', password_hash: null,
  },
  {
    name: 'عمر خالد', handle: 'omar_codes', email: 'omar@coders.local',
    bio: 'مطور باك إند — Node.js و Postgres.', location: 'الجيزة',
    verified: false, is_admin: false, onboarded: true, discoverable_by_email: true,
    auth_provider: 'email', password_hash: null,
  },
  {
    name: 'ليلى حسن', handle: 'laila_js', email: 'laila@coders.local',
    bio: 'مهتمة بجافاسكربت وتعليم البرمجة.', location: 'الإسكندرية',
    verified: false, is_admin: false, onboarded: true, discoverable_by_email: true,
    auth_provider: 'email', password_hash: null,
  },
  {
    name: 'يوسف محمد', handle: 'yusuf_flutter', email: 'yusuf@coders.local',
    bio: 'مطور تطبيقات موبايل — Flutter.', location: 'المنصورة',
    verified: false, is_admin: false, onboarded: true, discoverable_by_email: true,
    auth_provider: 'email', password_hash: null,
  },
  {
    name: 'مريم علي', handle: 'mariam_py', email: 'mariam@coders.local',
    bio: 'مهندسة بيانات — Python وذكاء اصطناعي.', location: 'القاهرة',
    verified: false, is_admin: false, onboarded: true, discoverable_by_email: true,
    auth_provider: 'email', password_hash: null,
  },
];

export const SEED_POSTS = [
  {
    by: 'coders', type: 'text',
    content: 'أهلاً بيكم في كودرز! 🎉 منصة المطورين العرب — شارك كودك، اسأل، اتعلم، وتابع مطورين زيك. أول منشور من الحساب الرسمي. #كودرز #برمجة',
  },
  {
    by: 'sara_dev', type: 'code', code_lang: 'tsx',
    content: 'مكوّن React صغير لعرض كود مع أرقام السطور — حد جرب طريقة أبسط؟',
    code: 'function CodeLine({ n, text }) {\n  return (\n    <div className="line">\n      <span>{n}</span>\n      <code>{text}</code>\n    </div>\n  );\n}',
  },
  {
    by: 'omar_codes', type: 'text',
    content: 'نصيحة للي بيبدأ باك إند: افهم الـ HTTP كويس قبل ما تمسك أي فريمورك. الفريمورك بيتغير، والأساس بيفضل. #نصيحة #باك_إند',
  },
  {
    by: 'laila_js', type: 'poll',
    content: 'أي إطار عمل بتفضل لتطبيق ويب جديد؟',
    poll: ['React', 'Vue', 'Svelte', 'Angular'],
  },
  {
    by: 'yusuf_flutter', type: 'code', code_lang: 'dart',
    content: 'ودجت Flutter لزر تحميل فيه حالة انتظار — نظيف وسهل إعادة استخدامه.',
    code: 'class LoadingButton extends StatelessWidget {\n  final bool loading;\n  final VoidCallback onPressed;\n  const LoadingButton({required this.loading, required this.onPressed});\n  @override\n  Widget build(BuildContext context) {\n    return ElevatedButton(\n      onPressed: loading ? null : onPressed,\n      child: loading ? const CircularProgressIndicator() : const Text("حفظ"),\n    );\n  }\n}',
  },
  {
    by: 'mariam_py', type: 'text',
    content: 'بدأت سلسلة شرح pandas من الصفر للمبتدئين — لو حد عايز موضوع معين في تحليل البيانات يكتبلي في التعليقات. #بايثون #بيانات',
  },
  {
    by: 'coders', type: 'poll',
    content: 'إيه أكتر حاجة عايزينها في كودرز الفترة الجاية؟',
    poll: ['تحديات برمجية', 'دروس فيديو', 'وظائف للمطورين', 'مشاريع جماعية'],
  },
  {
    by: 'sara_dev', type: 'text',
    content: 'الـ dark mode مش رفاهية — عينيك هتشكرك بعد ٨ ساعات كود. 😄 #تجربة_مستخدم',
  },
];

export const SEED_COMPANY = {
  name: 'كودرز', handle: 'coders',
  bio: 'منصة كودرز — مجتمع المطورين العرب. شارك كودك، اسأل، اتعلم، وتابع مطورين زيك.',
  website: 'https://codersapp.site', location: 'القاهرة', industry: 'تقنية', size: '1-10',
  verified: true, verification_requested: false,
};

export async function seedIfEmpty(db) {
  const n = await db.countUsers();
  if (n > 0) return false;
  const ids = {};
  for (const u of SEED_USERS) {
    const created = await db.createUser({ ...u, suspended: false });
    ids[u.handle] = created.id;
  }
  // The platform's own official company page — the first company on the
  // platform, owned by the @coders seed account (id 1 on a fresh install),
  // verified (gold badge) from the start. The @coders account cannot sign
  // in, so this is created directly by the seed, not through any flow.
  await db.createCompany({ ...SEED_COMPANY, owner_id: ids.coders });
  for (const p of SEED_POSTS) {
    const userId = ids[p.by];
    const post = await db.createPost({
      user_id: userId, type: p.type,
      content: p.content || '', code: p.code || null, code_lang: p.code_lang || null,
      reply_policy: 'everyone', disclose_paid: false, disclose_ai: false,
      created_at: new Date(Date.now() - Math.floor(Math.random() * 20 + 2) * 3600 * 1000).toISOString(),
    });
    if (p.type === 'poll' && p.poll) {
      // poll options are added through the db layer directly (no endpoint needed for seed)
      const opts = p.poll;
      if (typeof db.addPollOptions === 'function') await db.addPollOptions(post.id, opts);
    }
  }
  // a few starter follows so the Following tab is not empty for new users
  const sara = ids.sara_dev, omar = ids.omar_codes, laila = ids.laila_js;
  await db.follow(sara, omar);
  await db.follow(omar, sara);
  await db.follow(laila, sara);
  console.log('[seed] seeded community accounts + posts');
  return true;
}
