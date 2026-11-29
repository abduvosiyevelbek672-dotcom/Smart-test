# Smart Test (Netlify)

O'qituvchi fayl yuklaydi, sun'iy intellekt test tuzadi, talabalar kod + ism bilan kiradi (hisob kerak emas).

## Joylash (GitHub orqali, tavsiya etiladi)
1. Bu papkani GitHub'ga yuklang (yangi repozitoriy).
2. app.netlify.com -> Add new site -> Import from Git -> shu repozitoriyni tanlang. Sozlamalar netlify.toml'da tayyor.
3. Site configuration -> Environment variables ga qo'shing:
   - ANTHROPIC_API_KEY  (console.anthropic.com dan olingan kalit)
   - SESSION_SECRET     (uzun tasodifiy matn, kamida 32 belgi)
   - INVITE_CODE        (ixtiyoriy: o'qituvchi ro'yxatdan o'tishi uchun maxfiy kod; qo'ysangiz begonalar hisob ocha olmaydi)
   - MAX_GEN_PER_DAY    (ixtiyoriy, bir o'qituvchi kuniga nechta test tuzishi, standart 30)
   - ANTHROPIC_MODEL    (ixtiyoriy, standart claude-sonnet-5-5)
4. Deploys -> Trigger deploy. Tayyor bo'lgach Netlify bergan havolani talabalarga bering.
