// Daily profile-matched job digest — runs each day at 2pm UTC.
// Posts only new visa-sponsorship roles paying £37,000 or more that match
// Amal's IT/systems profile or Roja's compliance/security profile.
export const config = { runtime: "nodejs", maxDuration: 60 };

const SUPA_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHANNEL_ID = process.env.TELEGRAM_CHANNEL_ID;
const CRON_SECRET = process.env.CRON_SECRET;

const MINIMUM_SALARY = 37000;
// Only established job boards approved for the automatic Telegram digest.
// Other sources remain in the database, but are not posted automatically.
const TRUSTED_JOB_SOURCES = new Set([
  "www.adzuna.co.uk",
  "www.reed.co.uk",
]);
const PROFILE_MATCHES = [
  {
    name: "Amal — IT and systems",
    terms: [
      "it systems engineer", "systems engineer", "systems administrator",
      "system administrator", "infrastructure engineer", "infrastructure support",
      "it support", "service desk", "desktop support", "technical support",
      "network engineer", "network administrator", "microsoft 365", "azure",
      "active directory", "endpoint", "intune", "windows server"
    ]
  },
  {
    name: "Roja — compliance and security",
    terms: [
      "compliance officer", "compliance manager", "regulatory compliance",
      "information compliance", "information governance", "data protection",
      "research integrity", "research compliance", "information security",
      "security compliance", "cyber security", "cybersecurity",
      "governance risk", "risk and compliance", "audit and compliance"
    ]
  }
];

async function sendTelegram(chatId, text) {
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  return response.ok;
}

async function supaFetch(path) {
  const response = await fetch(`${SUPA_URL}/rest/v1${path}`, {
    headers: {
      "Content-Type": "application/json",
      apikey: SUPA_KEY,
      Authorization: `Bearer ${SUPA_KEY}`,
    },
  });
  if (!response.ok) throw new Error("Could not load jobs for the weekly digest");
  return response.status === 204 ? null : response.json();
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Returns the lowest advertised annual pound salary. This intentionally excludes
// hourly, daily, competitive, and unspecified salaries instead of guessing.
function annualSalaryFloor(salary) {
  const text = String(salary || "").toLowerCase().replace(/,/g, "");
  if (!text || /hour|daily|per day|competitive|negotiable|depending/.test(text)) return null;
  const values = [...text.matchAll(/£\s*(\d+(?:\.\d+)?)\s*k?\b/g)]
    .map(match => {
      const raw = Number(match[1]);
      return /k\b/.test(match[0]) ? raw * 1000 : raw;
    })
    .filter(Number.isFinite);
  return values.length ? Math.min(...values) : null;
}

function matchingProfiles(job) {
  const searchable = `${job.title || ""} ${job.company || ""} ${job.sector || ""}`.toLowerCase();
  return PROFILE_MATCHES.filter(profile => profile.terms.some(term => searchable.includes(term)));
}

function isTrustedTechnologyJob(job) {
  try {
    const host = new URL(job.url).hostname.toLowerCase();
    return TRUSTED_JOB_SOURCES.has(host) && job.sector === "Technology";
  } catch {
    return false;
  }
}

function jobLine(job, index) {
  let line = `${index}. <b>${escapeHtml(job.title)}</b>\n`;
  line += `   🏢 ${escapeHtml(job.company)}\n`;
  line += `   📍 ${escapeHtml(job.location)}\n`;
  line += `   💰 ${escapeHtml(job.salary)}\n`;
  if (job.url) line += `   🔗 <a href="${escapeHtml(job.url)}">Apply now</a>\n`;
  return `${line}\n`;
}

function formatGroupPost(jobs) {
  const date = new Date().toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long"
  });
  const groups = PROFILE_MATCHES.map(profile => ({
    profile,
    jobs: jobs.filter(job => job.profiles.includes(profile.name)).slice(0, 5),
  }));

  let message = `🎯 <b>Today's £37k+ Sponsorship Matches — ${date}</b>\n`;
  message += "Roles added in the previous 24 hours, matched to your profiles.\n\n";

  let total = 0;
  for (const group of groups) {
    if (!group.jobs.length) continue;
    message += `<b>${escapeHtml(group.profile.name)}</b>\n\n`;
    group.jobs.forEach((job, index) => { message += jobLine(job, index + 1); });
    total += group.jobs.length;
  }

  if (!total) {
    message += "No new £37k+ sponsorship matches were found for either profile today.\n\n";
  }

  message += "─────────────────────\n";
  message += "🔍 <a href=\"https://mentorgramai.com/jobs\">Browse sponsorship jobs</a>";
  return message.slice(0, 4096);
}

export default async function handler(req, res) {
  const auth = req.headers.authorization || "";
  if (auth !== `Bearer ${CRON_SECRET}`) {
    return res.status(401).json({ error: "Unauthorised" });
  }

  try {
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const jobs = await supaFetch(
      `/jobs?select=title,company,location,salary,sector,sponsorship,url,created_at` +
      `&sponsorship=eq.true&created_at=gte.${encodeURIComponent(oneDayAgo)}` +
      `&order=created_at.desc&limit=500`
    );

    const matched = (jobs || [])
      .map(job => ({ ...job, profiles: matchingProfiles(job) }))
      .filter(job =>
        isTrustedTechnologyJob(job) &&
        annualSalaryFloor(job.salary) >= MINIMUM_SALARY &&
        job.profiles.length
      );

    const sent = await sendTelegram(CHANNEL_ID, formatGroupPost(matched));
    if (!sent) throw new Error("Telegram did not accept the weekly post");

    return res.status(200).json({
      message: "Profile-matched digest sent",
      matched: matched.length,
      minimum_salary: MINIMUM_SALARY,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
