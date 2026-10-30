require("dotenv").config();
const crypto = require("crypto");
const {
  Client,
  GatewayIntentBits,
  Events,
  PermissionsBitField,
  REST,
  Routes,
  SlashCommandBuilder,
  MessageFlags,
} = require("discord.js");

const { createClient } = require("@supabase/supabase-js");

const {
  DISCORD_TOKEN,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  QUEST_APP_URL,
} = process.env;

if (!DISCORD_TOKEN) {
  throw new Error("Missing DISCORD_TOKEN in .env");
}

if (!SUPABASE_URL) {
  throw new Error("Missing SUPABASE_URL in .env");
}

if (!SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY in .env");
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
);

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
});

const XP_PER_MESSAGE = 2;
const XP_COOLDOWN_MS = 60 * 1000;
const MIN_MESSAGE_LENGTH = 5;
const DUPLICATE_MESSAGE_WINDOW_MS = 10 * 60 * 1000;

const LEVEL_THRESHOLDS = [
  { level: 1, xp: 0 },
  { level: 2, xp: 100 },
  { level: 3, xp: 250 },
  { level: 4, xp: 500 },
  { level: 5, xp: 850 },
  { level: 6, xp: 1300 },
  { level: 7, xp: 1850 },
  { level: 8, xp: 2500 },
  { level: 9, xp: 3250 },
  { level: 10, xp: 4100 },
];

/*
|--------------------------------------------------------------------------
| DISCORD LEVEL ROLES
|--------------------------------------------------------------------------
*/

const LEVEL_ROLE_IDS = {
  rookie: "1549499974948229242",
  apprentice: "1549500279073021993",
  warrior: "1549500440301805730",
  rebel: "1549500626025586748",
  legend: "1549500748277219479",
};

const ALL_LEVEL_ROLE_IDS = [
  LEVEL_ROLE_IDS.rookie,
  LEVEL_ROLE_IDS.apprentice,
  LEVEL_ROLE_IDS.warrior,
  LEVEL_ROLE_IDS.rebel,
  LEVEL_ROLE_IDS.legend,
];

function getRoleIdForLevel(level) {
  const numericLevel = Number(level) || 1;

  if (numericLevel >= 6) {
    return LEVEL_ROLE_IDS.legend;
  }

  if (numericLevel === 5) {
    return LEVEL_ROLE_IDS.rebel;
  }

  if (numericLevel === 4) {
    return LEVEL_ROLE_IDS.warrior;
  }

  if (numericLevel === 3) {
    return LEVEL_ROLE_IDS.apprentice;
  }

  if (numericLevel === 2) {
    return LEVEL_ROLE_IDS.rookie;
  }

  return null;
}

async function syncDiscordLevelRole(message, level) {
  if (!message.guild) {
    return;
  }

  const targetRoleId = getRoleIdForLevel(level);

  try {
    const member = await message.guild.members.fetch(
      message.author.id,
    );

    const rolesToRemove = ALL_LEVEL_ROLE_IDS.filter(
      (roleId) =>
        roleId !== targetRoleId &&
        member.roles.cache.has(roleId),
    );

    if (rolesToRemove.length > 0) {
      await member.roles.remove(
        rolesToRemove,
        "Hedera Quest level role update",
      );
    }

    if (!targetRoleId) {
      console.log(
        `[ROLE] ${message.author.username} -> Level ${level} | No level role`,
      );
      return;
    }

    if (!member.roles.cache.has(targetRoleId)) {
      await member.roles.add(
        targetRoleId,
        "Hedera Quest level role update",
      );
    }

    const role = message.guild.roles.cache.get(
      targetRoleId,
    );

    console.log(
      `[ROLE] ${message.author.username} -> Level ${level} | ${
        role ? role.name : targetRoleId
      }`,
    );
  } catch (error) {
    console.error(
      `[ROLE] Failed to sync level role for ${message.author.username}:`,
      error,
    );
  }
}

/*
|--------------------------------------------------------------------------
| ACHIEVEMENTS
|--------------------------------------------------------------------------
*/

const ACHIEVEMENTS = {
  first_steps: {
    name: "First Steps",
    description: "Earn your first XP from Discord.",
  },

  xp_hunter: {
    name: "XP Hunter",
    description: "Reach 100 XP.",
  },

  level_up: {
    name: "Level Up",
    description: "Reach Level 2.",
  },

  three_day_streak: {
    name: "3-Day Streak",
    description: "Maintain a 3-day daily streak.",
  },

  seven_day_streak: {
    name: "7-Day Streak",
    description: "Maintain a 7-day daily streak.",
  },

  five_hundred_xp: {
    name: "500 XP",
    description: "Reach 500 XP.",
  },
};

/*
|--------------------------------------------------------------------------
| LEVEL CALCULATION
|--------------------------------------------------------------------------
*/

function getLevelFromXP(xp) {
  let currentLevel = LEVEL_THRESHOLDS[0];

  for (const threshold of LEVEL_THRESHOLDS) {
    if (xp >= threshold.xp) {
      currentLevel = threshold;
    } else {
      break;
    }
  }

  return currentLevel.level;
}

/*
|--------------------------------------------------------------------------
| MESSAGE QUALITY / DUPLICATE PROTECTION
|--------------------------------------------------------------------------
*/

function normalizeMessageContent(content) {
  return content
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function isRepeatedCharacterMessage(content) {
  const cleaned = content
    .replace(/\s/g, "")
    .toLowerCase();

  if (cleaned.length < 5) {
    return false;
  }

  const uniqueCharacters = new Set(cleaned);

  if (uniqueCharacters.size === 1) {
    return true;
  }

  const characterCounts = {};

  for (const character of cleaned) {
    characterCounts[character] =
      (characterCounts[character] || 0) + 1;
  }

  const highestCount = Math.max(
    ...Object.values(characterCounts),
  );

  const repeatedRatio =
    highestCount / cleaned.length;

  return (
    cleaned.length >= 8 &&
    repeatedRatio >= 0.85
  );
}

function isLowQualityMessage(content) {
  const trimmed = content.trim();

  if (trimmed.length < MIN_MESSAGE_LENGTH) {
    return true;
  }

  if (isRepeatedCharacterMessage(trimmed)) {
    return true;
  }

  const withoutSpaces = trimmed.replace(/\s/g, "");

  if (!withoutSpaces) {
    return true;
  }

  const meaningfulCharacters = withoutSpaces.replace(
    /[^\p{L}\p{N}]/gu,
    "",
  );

  if (!meaningfulCharacters) {
    return true;
  }

  const meaningfulRatio =
    meaningfulCharacters.length /
    withoutSpaces.length;

  if (
    withoutSpaces.length >= 8 &&
    meaningfulRatio < 0.25
  ) {
    return true;
  }

  return false;
}

async function hasDatabaseCooldown(discordUserId) {
  const cooldownSince = new Date(
    Date.now() - XP_COOLDOWN_MS,
  ).toISOString();

  const {
    data: recentEvent,
    error,
  } = await supabase
    .from("discord_xp_events")
    .select(
      "id, created_at, message_id, xp_amount",
    )
    .eq(
      "discord_user_id",
      discordUserId,
    )
    .gte(
      "created_at",
      cooldownSince,
    )
    .order("created_at", {
      ascending: false,
    })
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error(
      "Discord XP cooldown lookup error:",
      error,
    );

    return {
      blocked: false,
      error: true,
    };
  }

  if (!recentEvent) {
    return {
      blocked: false,
      error: false,
    };
  }

  const createdAt = new Date(
    recentEvent.created_at,
  ).getTime();

  const elapsed = Date.now() - createdAt;

  if (elapsed < XP_COOLDOWN_MS) {
    const remainingSeconds = Math.ceil(
      (XP_COOLDOWN_MS - elapsed) / 1000,
    );

    return {
      blocked: true,
      error: false,
      remainingSeconds,
    };
  }

  return {
    blocked: false,
    error: false,
  };
}

async function hasDatabaseDuplicateMessage(
  discordUserId,
  normalizedContent,
) {
  const duplicateSince = new Date(
    Date.now() - DUPLICATE_MESSAGE_WINDOW_MS,
  ).toISOString();

  const {
    data: duplicateEvent,
    error,
  } = await supabase
    .from("discord_xp_events")
    .select(
      "id, message_id, created_at, normalized_content",
    )
    .eq(
      "discord_user_id",
      discordUserId,
    )
    .eq(
      "normalized_content",
      normalizedContent,
    )
    .gte(
      "created_at",
      duplicateSince,
    )
    .order("created_at", {
      ascending: false,
    })
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error(
      "Discord duplicate-message lookup error:",
      error,
    );

    return {
      duplicate: false,
      error: true,
    };
  }

  if (!duplicateEvent) {
    return {
      duplicate: false,
      error: false,
    };
  }

  return {
    duplicate: true,
    error: false,
    previousMessageId:
      duplicateEvent.message_id,
  };
}

async function isMessageEligibleForXP(message) {
  const content = message.content.trim();

  if (isLowQualityMessage(content)) {
    console.log(
      `[XP BLOCKED] ${message.author.username} -> low-quality message: "${content}"`,
    );

    return false;
  }

  const normalizedContent =
    normalizeMessageContent(content);

  const duplicateCheck =
    await hasDatabaseDuplicateMessage(
      message.author.id,
      normalizedContent,
    );

  if (duplicateCheck.error) {
    return false;
  }

  if (duplicateCheck.duplicate) {
    console.log(
      `[XP BLOCKED] ${message.author.username} -> duplicate message: "${content}"`,
    );

    return false;
  }

  return true;
}

/*
|--------------------------------------------------------------------------
| DAILY STREAK
|--------------------------------------------------------------------------
*/

function getPakistanDateString() {
  return new Intl.DateTimeFormat(
    "en-CA",
    {
      timeZone: "Asia/Karachi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    },
  ).format(new Date());
}

function getPreviousDateString(dateString) {
  const [year, month, day] =
    dateString.split("-").map(Number);

  const date = new Date(
    Date.UTC(
      year,
      month - 1,
      day,
    ),
  );

  date.setUTCDate(
    date.getUTCDate() - 1,
  );

  return date.toISOString().slice(0, 10);
}

async function updateDailyStreak(
  message,
  walletAddress,
) {
  const discordUserId =
    message.author.id;

  const discordUsername =
    message.author.username;

  const today =
    getPakistanDateString();

  const {
    data: existingStreak,
    error: streakLookupError,
  } =
    await supabase
      .from("discord_streaks")
      .select(
        "id, discord_user_id, discord_username, wallet_address, current_streak, longest_streak, last_active_date",
      )
      .eq(
        "discord_user_id",
        discordUserId,
      )
      .maybeSingle();

  if (streakLookupError) {
    console.error(
      "Daily streak lookup error:",
      streakLookupError,
    );

    return null;
  }

  if (!existingStreak) {
    const {
      data: newStreak,
      error: streakInsertError,
    } =
      await supabase
        .from("discord_streaks")
        .insert({
          discord_user_id:
            discordUserId,
          discord_username:
            discordUsername,
          wallet_address:
            walletAddress,
          current_streak: 1,
          longest_streak: 1,
          last_active_date:
            today,
        })
        .select(
          "current_streak, longest_streak, last_active_date",
        )
        .single();

    if (streakInsertError) {
      console.error(
        "Daily streak insert error:",
        streakInsertError,
      );

      return null;
    }

    console.log(
      `[STREAK] ${discordUsername} -> 1 day streak`,
    );

    return newStreak;
  }

  const currentStreak =
    Number(
      existingStreak.current_streak,
    ) || 0;

  const longestStreak =
    Number(
      existingStreak.longest_streak,
    ) || 0;

  const lastActiveDate =
    existingStreak.last_active_date;

  if (lastActiveDate === today) {
    return {
      current_streak:
        currentStreak,
      longest_streak:
        longestStreak,
      last_active_date:
        today,
    };
  }

  const yesterday =
    getPreviousDateString(today);

  let newCurrentStreak;

  if (lastActiveDate === yesterday) {
    newCurrentStreak =
      currentStreak + 1;
  } else {
    newCurrentStreak = 1;
  }

  const newLongestStreak =
    Math.max(
      longestStreak,
      newCurrentStreak,
    );

  const {
    data: updatedStreak,
    error: streakUpdateError,
  } =
    await supabase
      .from("discord_streaks")
      .update({
        discord_username:
          discordUsername,
        wallet_address:
          walletAddress,
        current_streak:
          newCurrentStreak,
        longest_streak:
          newLongestStreak,
        last_active_date:
          today,
        updated_at:
          new Date().toISOString(),
      })
      .eq(
        "discord_user_id",
        discordUserId,
      )
      .select(
        "current_streak, longest_streak, last_active_date",
      )
      .single();

  if (streakUpdateError) {
    console.error(
      "Daily streak update error:",
      streakUpdateError,
    );

    return null;
  }

  if (
    newCurrentStreak >
    currentStreak
  ) {
    console.log(
      `[STREAK] ${discordUsername} -> ${newCurrentStreak} day streak | Longest: ${newLongestStreak}`,
    );
  } else {
    console.log(
      `[STREAK] ${discordUsername} -> streak reset to 1 | Longest: ${newLongestStreak}`,
    );
  }

  return updatedStreak;
}

async function showStreak(message) {
  const discordUserId =
    message.author.id;

  const {
    data: streak,
    error,
  } = await supabase
    .from("discord_streaks")
    .select(
      "current_streak, longest_streak, last_active_date",
    )
    .eq(
      "discord_user_id",
      discordUserId,
    )
    .maybeSingle();

  if (error) {
    console.error(
      "Discord streak lookup error:",
      error,
    );

    await message.reply(
      "Unable to load your daily streak right now. Please try again.",
    );

    return;
  }

  if (!streak) {
    await message.reply(
      [
        "🔥 **Your Daily Streak**",
        "",
        "You don't have an active streak yet.",
        "",
        "Send an eligible message to start your streak.",
      ].join("\n"),
    );

    return;
  }

  const currentStreak =
    Number(
      streak.current_streak,
    ) || 0;

  const longestStreak =
    Number(
      streak.longest_streak,
    ) || 0;

  await message.reply(
    [
      "🔥 **Your Daily Streak**",
      "",
      `🔥 Current streak: **${currentStreak} day${
        currentStreak === 1 ? "" : "s"
      }**`,
      `🏆 Longest streak: **${longestStreak} day${
        longestStreak === 1 ? "" : "s"
      }**`,
      `📅 Last active: **${streak.last_active_date}**`,
    ].join("\n"),
  );

  console.log(
    `[STREAK] ${message.author.username} | Current: ${currentStreak} | Longest: ${longestStreak}`,
  );
}

/*
|--------------------------------------------------------------------------
| ACHIEVEMENTS
|--------------------------------------------------------------------------
*/

async function awardAchievement(
  message,
  walletAddress,
  achievementKey,
) {
  const achievement =
    ACHIEVEMENTS[achievementKey];

  if (!achievement) {
    console.error(
      `[ACHIEVEMENT] Unknown achievement key: ${achievementKey}`,
    );

    return false;
  }

  const discordUserId =
    message.author.id;

  const discordUsername =
    message.author.username;

  const {
    data: existingAchievement,
    error: lookupError,
  } =
    await supabase
      .from("discord_achievements")
      .select("id")
      .eq(
        "discord_user_id",
        discordUserId,
      )
      .eq(
        "achievement_key",
        achievementKey,
      )
      .maybeSingle();

  if (lookupError) {
    console.error(
      "Achievement lookup error:",
      lookupError,
    );

    return false;
  }

  if (existingAchievement) {
    return false;
  }

  const {
    error: insertError,
  } =
    await supabase
      .from("discord_achievements")
      .insert({
        discord_user_id:
          discordUserId,
        discord_username:
          discordUsername,
        wallet_address:
          walletAddress,
        achievement_key:
          achievementKey,
        achievement_name:
          achievement.name,
        achievement_description:
          achievement.description,
      });

  if (insertError) {
    if (
      insertError.code ===
      "23505"
    ) {
      return false;
    }

    console.error(
      "Achievement insert error:",
      insertError,
    );

    return false;
  }

  console.log(
    `[ACHIEVEMENT] ${discordUsername} earned "${achievement.name}"`,
  );

  try {
    await message.reply(
      `🏅 **Achievement Unlocked!**\n\n**${achievement.name}**\n${achievement.description}`,
    );
  } catch (replyError) {
    console.error(
      "Achievement notification error:",
      replyError,
    );
  }

  return true;
}

async function checkDiscordAchievements(
  message,
  walletAddress,
  xp,
  level,
  streak,
) {
  const currentXP =
    Number(xp) || 0;

  const currentLevel =
    Number(level) || 0;

  const currentStreak =
    streak &&
    Number(
      streak.current_streak,
    );

  const safeCurrentStreak =
    Number.isFinite(currentStreak)
      ? currentStreak
      : 0;

  if (currentXP >= 2) {
    await awardAchievement(
      message,
      walletAddress,
      "first_steps",
    );
  }

  if (currentXP >= 100) {
    await awardAchievement(
      message,
      walletAddress,
      "xp_hunter",
    );
  }

  if (currentLevel >= 2) {
    await awardAchievement(
      message,
      walletAddress,
      "level_up",
    );
  }

  if (safeCurrentStreak >= 3) {
    await awardAchievement(
      message,
      walletAddress,
      "three_day_streak",
    );
  }

  if (safeCurrentStreak >= 7) {
    await awardAchievement(
      message,
      walletAddress,
      "seven_day_streak",
    );
  }

  if (currentXP >= 500) {
    await awardAchievement(
      message,
      walletAddress,
      "five_hundred_xp",
    );
  }
}

async function showAchievements(message) {
  const discordUserId =
    message.author.id;

  const {
    data: achievements,
    error,
  } = await supabase
    .from("discord_achievements")
    .select(
      "achievement_name, achievement_description, earned_at",
    )
    .eq(
      "discord_user_id",
      discordUserId,
    )
    .order("earned_at", {
      ascending: true,
    });

  if (error) {
    console.error(
      "Discord achievements lookup error:",
      error,
    );

    await message.reply(
      "Unable to load your achievements right now. Please try again.",
    );

    return;
  }

  if (
    !achievements ||
    achievements.length === 0
  ) {
    await message.reply(
      [
        "🏅 **Your Achievements**",
        "",
        "You haven't unlocked any achievements yet.",
        "",
        "Keep earning XP and building your streak!",
      ].join("\n"),
    );

    return;
  }

  const achievementLines =
    achievements.map(
      (achievement, index) => {
        return `${index + 1}. 🏅 **${achievement.achievement_name}** — ${achievement.achievement_description}`;
      },
    );

  await message.reply(
    [
      "🏅 **Your Achievements**",
      "",
      ...achievementLines,
      "",
      `Total unlocked: **${achievements.length}**`,
    ].join("\n"),
  );

  console.log(
    `[ACHIEVEMENTS] ${message.author.username} | Unlocked: ${achievements.length}`,
  );
}

/*
|--------------------------------------------------------------------------
| DISCORD QUESTS / CHALLENGES
|--------------------------------------------------------------------------
*/

async function getActiveDiscordQuests() {
  const {
    data: quests,
    error,
  } = await supabase
    .from("discord_quests")
    .select(
      "id, quest_key, quest_name, quest_description, xp_reward, quest_type, target_value, active",
    )
    .eq("active", true)
    .order("created_at", {
      ascending: true,
    });

  if (error) {
    console.error(
      "Discord quests lookup error:",
      error,
    );

    return {
      quests: [],
      error: true,
    };
  }

  return {
    quests: quests || [],
    error: false,
  };
}

async function getDiscordQuestMessageCount(
  discordUserId,
) {
  const {
    count,
    error,
  } = await supabase
    .from("discord_xp_events")
    .select("id", {
      count: "exact",
      head: true,
    })
    .eq(
      "discord_user_id",
      discordUserId,
    );

  if (error) {
    console.error(
      "Discord quest message-count lookup error:",
      error,
    );

    return {
      count: 0,
      error: true,
    };
  }

  return {
    count: Number(count) || 0,
    error: false,
  };
}

async function getCompletedDiscordQuests(
  discordUserId,
) {
  const {
    data: completions,
    error,
  } = await supabase
    .from("discord_quest_completions")
    .select(
      "quest_id, xp_awarded, completed_at",
    )
    .eq(
      "discord_user_id",
      discordUserId,
    );

  if (error) {
    console.error(
      "Discord quest completion lookup error:",
      error,
    );

    return {
      completions: [],
      error: true,
    };
  }

  return {
    completions: completions || [],
    error: false,
  };
}

async function getDiscordQuestProgress(
  message,
  quest,
) {
  if (
    quest.quest_type ===
    "message_count"
  ) {
    const result =
      await getDiscordQuestMessageCount(
        message.author.id,
      );

    return result.error
      ? null
      : result.count;
  }

  if (
    quest.quest_type === "xp"
  ) {
    const {
      data: linkRecord,
      error: linkError,
    } = await supabase
      .from("discord_wallet_links")
      .select("wallet_address")
      .eq(
        "discord_user_id",
        message.author.id,
      )
      .eq("used", true)
      .order("created_at", {
        ascending: false,
      })
      .limit(1)
      .maybeSingle();

    if (
      linkError ||
      !linkRecord
    ) {
      return 0;
    }

    const {
      data: user,
      error: userError,
    } = await supabase
      .from("users")
      .select("xp")
      .eq(
        "wallet_address",
        linkRecord.wallet_address,
      )
      .maybeSingle();

    if (
      userError ||
      !user
    ) {
      return 0;
    }

    return Number(user.xp) || 0;
  }

  if (
    quest.quest_type ===
    "streak"
  ) {
    const {
      data: streak,
      error,
    } = await supabase
      .from("discord_streaks")
      .select("current_streak")
      .eq(
        "discord_user_id",
        message.author.id,
      )
      .maybeSingle();

    if (
      error ||
      !streak
    ) {
      return 0;
    }

    return (
      Number(
        streak.current_streak,
      ) || 0
    );
  }

  return 0;
}

function getQuestProgressLabel(
  quest,
  progress,
) {
  const safeProgress =
    Number(progress) || 0;

  const target =
    Number(
      quest.target_value,
    ) || 1;

  const cappedProgress =
    Math.min(
      safeProgress,
      target,
    );

  return `${cappedProgress}/${target}`;
}

async function awardQuestReward(
  message,
  quest,
  walletAddress,
) {
  const discordUserId =
    message.author.id;

  const discordUsername =
    message.author.username;

  const {
    data: existingCompletion,
    error: completionLookupError,
  } = await supabase
    .from("discord_quest_completions")
    .select("id")
    .eq(
      "discord_user_id",
      discordUserId,
    )
    .eq(
      "quest_id",
      quest.id,
    )
    .maybeSingle();

  if (completionLookupError) {
    console.error(
      "Discord quest completion lookup error:",
      completionLookupError,
    );

    return false;
  }

  if (existingCompletion) {
    return false;
  }

  const {
    data: completion,
    error: completionInsertError,
  } = await supabase
    .from("discord_quest_completions")
    .insert({
      discord_user_id:
        discordUserId,
      discord_username:
        discordUsername,
      wallet_address:
        walletAddress,
      quest_id:
        quest.id,
      xp_awarded:
        Number(
          quest.xp_reward,
        ) || 0,
    })
    .select("id")
    .single();

  if (completionInsertError) {
    if (
      completionInsertError.code ===
      "23505"
    ) {
      return false;
    }

    console.error(
      "Discord quest completion insert error:",
      completionInsertError,
    );

    return false;
  }

  const questXP =
    Number(
      quest.xp_reward,
    ) || 0;

  if (questXP <= 0) {
    console.log(
      `[QUEST] ${discordUsername} completed "${quest.quest_name}" | No XP reward`,
    );

    return true;
  }

  const {
    data: user,
    error: userLookupError,
  } = await supabase
    .from("users")
    .select(
      "id, wallet_address, xp, level",
    )
    .eq(
      "wallet_address",
      walletAddress,
    )
    .maybeSingle();

  if (
    userLookupError ||
    !user
  ) {
    console.error(
      "Discord quest reward user lookup error:",
      userLookupError ||
        `No user found for wallet ${walletAddress}`,
    );

    await supabase
      .from(
        "discord_quest_completions",
      )
      .delete()
      .eq(
        "id",
        completion.id,
      );

    return false;
  }

  const currentXP =
    Number(user.xp) || 0;

  const newXP =
    currentXP + questXP;

  const newLevel =
    getLevelFromXP(newXP);

  const {
    error: rewardUpdateError,
  } = await supabase
    .from("users")
    .update({
      xp: newXP,
      level: newLevel,
    })
    .eq("id", user.id);

  if (rewardUpdateError) {
    console.error(
      "Discord quest reward XP update error:",
      rewardUpdateError,
    );

    await supabase
      .from(
        "discord_quest_completions",
      )
      .delete()
      .eq(
        "id",
        completion.id,
      );

    return false;
  }

  await message.reply(
    [
      "🎯 **Quest Completed!**",
      "",
      `**${quest.quest_name}**`,
      quest.quest_description,
      "",
      `🎁 Reward: **+${questXP} XP**`,
      `💎 Total XP: **${newXP}**`,
      `🏆 Level: **${newLevel}**`,
    ].join("\n"),
  );

// Automatically sync campaign roles after quest completion.
try {
  const campaignProgress = await getCampaignProgress(
    message.author.id,
    link.wallet_address,
  );

  await syncCampaignRoles(
    message.guild,
    message.author.id,
    campaignProgress,
  );
} catch (campaignError) {
  console.error(
    "[CAMPAIGN] Quest role sync failed:",
    campaignError,
  );
}

  console.log(
    `[QUEST] ${discordUsername} completed "${quest.quest_name}" | +${questXP} XP | Total XP: ${newXP} | Level: ${newLevel}`,
  );

  const {
    data: streak,
  } = await supabase
    .from("discord_streaks")
    .select(
      "current_streak, longest_streak, last_active_date",
    )
    .eq(
      "discord_user_id",
      discordUserId,
    )
    .maybeSingle();

  await checkDiscordAchievements(
    message,
    walletAddress,
    newXP,
    newLevel,
    streak,
  );

  await syncDiscordLevelRole(
  message,
  newLevel,
);

// Automatically sync campaign roles after XP.
try {
  const campaignProgress = await getCampaignProgress(
    message.author.id,
    walletAddress,
  );

  await syncCampaignRoles(
    message.guild,
    message.author.id,
    campaignProgress,
  );
} catch (campaignError) {
  console.error(
    "[CAMPAIGN] Automatic role sync failed:",
    campaignError,
  );
}

return true;
}

async function checkDiscordQuests(
  message,
  walletAddress,
) {
  const {
    quests,
    error: questsError,
  } =
    await getActiveDiscordQuests();

  if (questsError) {
    return;
  }

  if (!quests.length) {
    return;
  }

  const {
    completions,
    error: completionsError,
  } =
    await getCompletedDiscordQuests(
      message.author.id,
    );

  if (completionsError) {
    return;
  }

  const completedQuestIds =
    new Set(
      completions.map(
        (completion) =>
          completion.quest_id,
      ),
    );

  for (const quest of quests) {
    if (
      completedQuestIds.has(
        quest.id,
      )
    ) {
      continue;
    }

    const progress =
      await getDiscordQuestProgress(
        message,
        quest,
      );

    if (progress === null) {
      continue;
    }

    const target =
      Number(
        quest.target_value,
      ) || 1;

    if (progress < target) {
      continue;
    }

    await awardQuestReward(
      message,
      quest,
      walletAddress,
    );
  }
}

async function showQuests(message) {
  const discordUserId =
    message.author.id;

  const {
    data: linkRecord,
    error: linkError,
  } = await supabase
    .from("discord_wallet_links")
    .select("wallet_address")
    .eq(
      "discord_user_id",
      discordUserId,
    )
    .eq("used", true)
    .order("created_at", {
      ascending: false,
    })
    .limit(1)
    .maybeSingle();

  if (linkError) {
    console.error(
      "Discord quest wallet lookup error:",
      linkError,
    );

    await message.reply(
      "Unable to load your quests right now. Please try again.",
    );

    return;
  }

  if (
    !linkRecord ||
    !linkRecord.wallet_address
  ) {
    await message.reply(
      [
        "🎯 **Hedera Quest Challenges**",
        "",
        "Your Discord account is not linked to a Hedera wallet yet.",
        "",
        "Link your wallet first, then use `!quests` again.",
      ].join("\n"),
    );

    return;
  }

  const {
    quests,
    error: questsError,
  } =
    await getActiveDiscordQuests();

  if (questsError) {
    await message.reply(
      "Unable to load quests right now. Please try again.",
    );

    return;
  }

  if (!quests.length) {
    await message.reply(
      [
        "🎯 **Hedera Quest Challenges**",
        "",
        "There are no active quests right now.",
      ].join("\n"),
    );

    return;
  }

  const {
    completions,
    error: completionsError,
  } =
    await getCompletedDiscordQuests(
      discordUserId,
    );

  if (completionsError) {
    await message.reply(
      "Unable to load your quest progress right now. Please try again.",
    );

    return;
  }

  const completedQuestIds =
    new Set(
      completions.map(
        (completion) =>
          completion.quest_id,
      ),
    );

  const questLines = [];

  for (
    let index = 0;
    index < quests.length;
    index += 1
  ) {
    const quest =
      quests[index];

    const isCompleted =
      completedQuestIds.has(
        quest.id,
      );

    if (isCompleted) {
      questLines.push(
        `${index + 1}. ✅ **${quest.quest_name}** — Completed`,
      );

      continue;
    }

    const progress =
      await getDiscordQuestProgress(
        message,
        quest,
      );

    const progressLabel =
      getQuestProgressLabel(
        quest,
        progress,
      );

    questLines.push(
      `${index + 1}. 🎯 **${quest.quest_name}** — ${quest.quest_description}\n   Progress: **${progressLabel}** · Reward: **+${quest.xp_reward} XP**`,
    );
  }

  await message.reply(
    [
      "🎯 **Hedera Quest Challenges**",
      "",
      ...questLines,
      "",
      "Keep completing challenges to earn extra XP!",
    ].join("\n"),
  );

  console.log(
    `[QUESTS] ${message.author.username} | Active quests: ${quests.length}`,
  );
}

async function createDiscordAbuseFlag(
  message,
  walletAddress,
  flagType,
  reason,
) {
  try {
    const { error } = await supabase
      .from("discord_abuse_flags")
      .insert({
        discord_user_id:
          message.author.id,
        discord_username:
          message.author.username,
        wallet_address:
          walletAddress || null,
        flag_type:
          flagType,
        reason,
        status: "active",
      });

    if (error) {
      console.error(
        "Discord abuse flag insert error:",
        error,
      );

      return false;
    }

    console.log(
      `[ABUSE FLAG] ${message.author.username} | ${flagType} | ${reason}`,
    );

    return true;
  } catch (error) {
    console.error(
      "Discord abuse flag failed:",
      error,
    );

    return false;
  }
}


/*
|--------------------------------------------------------------------------
| DISCORD WALLET VERIFICATION SESSION
|--------------------------------------------------------------------------
*/


async function startDiscordVerification(interaction) {
  const user = interaction.user;
  const discordUserId = user.id;
  const discordUsername = user.username;

  const replyPrivate = async (content) => {
    await interaction.reply({
  content,
  flags: MessageFlags.Ephemeral,
});

    setTimeout(async () => {
      try {
        await interaction.deleteReply();
      } catch (error) {
        console.error(
          "[VERIFY] Private confirmation cleanup failed:",
          error,
        );
      }
    }, 14 * 60 * 1000);
  };

  if (!QUEST_APP_URL) {
    console.error("Missing QUEST_APP_URL in .env");

    await replyPrivate(
      "Wallet verification is temporarily unavailable. Please contact an administrator.",
    );
    return;
  }

  const { error: invalidateError } = await supabase
    .from("discord_verification_sessions")
    .update({ used: true })
    .eq("discord_user_id", discordUserId)
    .eq("used", false);

  if (invalidateError) {
    console.error(
      "Could not invalidate previous verification sessions:",
      invalidateError,
    );

    await replyPrivate(
      "Unable to start verification right now. Please try again.",
    );
    return;
  }

  const token = crypto.randomBytes(32).toString("hex");

  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  const expiresAt = new Date(
    Date.now() + 10 * 60 * 1000,
  ).toISOString();

  const { error: insertError } = await supabase
    .from("discord_verification_sessions")
    .insert({
      token_hash: tokenHash,
      discord_user_id: discordUserId,
      discord_username: discordUsername,
      used: false,
      expires_at: expiresAt,
    });

  if (insertError) {
    console.error(
      "Verification session creation failed:",
      insertError,
    );

    await replyPrivate(
      "Unable to start verification right now. Please try again.",
    );
    return;
  }

  const verificationUrl = new URL(
    "/discord-verify",
    QUEST_APP_URL,
  );

  verificationUrl.searchParams.set("token", token);

  try {
    await user.send({
      content: [
        "🐧 **Hedera Quest — Wallet Verification**",
        "",
        "Open the private link below to connect HashPack and verify your wallet.",
        "",
        verificationUrl.toString(),
        "",
        "⏳ This link expires in 10 minutes and can only be used for this Discord account.",
        "🔐 Never share this link with anyone.",
      ].join("\n"),
    });

    await replyPrivate(
      "📩 I've sent your wallet verification link in a DM. Check your Discord messages!",
    );
  } catch (dmError) {
    console.error(
      "Could not DM verification link:",
      dmError,
    );

    await supabase
      .from("discord_verification_sessions")
      .update({ used: true })
      .eq("token_hash", tokenHash)
      .eq("used", false);

    await replyPrivate(
      "I couldn't send you a DM. Enable direct messages from this server, then try `/verify` again. Your verification link was not posted publicly.",
    );
  }
}

/*
|--------------------------------------------------------------------------
| DISCORD WALLET LINKING
|--------------------------------------------------------------------------
*/

async function linkDiscordWallet(
  message,
  code,
) {
  const normalizedCode =
    code.trim().toUpperCase();

  if (!normalizedCode) {
    await message.reply(
      "Please provide your Discord linking code. Example: `!link ABC123`",
    );

    return;
  }

  const {
    data: linkRecord,
    error: linkLookupError,
  } =
    await supabase
      .from("discord_wallet_links")
      .select(
        "id, code, wallet_address, discord_user_id, discord_username, used, expires_at",
      )
      .eq(
        "code",
        normalizedCode,
      )
      .eq("used", false)
      .maybeSingle();

  if (linkLookupError) {
    console.error(
      "Discord linking-code lookup error:",
      linkLookupError,
    );

    await message.reply(
      "Unable to verify your linking code right now. Please try again.",
    );

    return;
  }

  if (!linkRecord) {
    await message.reply(
      "This linking code is invalid or has already been used.",
    );

    return;
  }

  if (
    new Date(
      linkRecord.expires_at,
    ).getTime() <= Date.now()
  ) {
    await message.reply(
      "This linking code has expired. Generate a new code from Hedera Quest.",
    );

    return;
  }

  const discordUserId =
    message.author.id;

  const discordUsername =
    message.author.username;

  const {
    data: existingDiscordLink,
    error: discordLinkError,
  } =
    await supabase
      .from("discord_wallet_links")
      .select(
        "id, wallet_address, discord_user_id, used",
      )
      .eq(
        "discord_user_id",
        discordUserId,
      )
      .eq("used", true)
      .order("created_at", {
        ascending: false,
      })
      .limit(1)
      .maybeSingle();

  if (discordLinkError) {
    console.error(
      "Existing Discord link lookup error:",
      discordLinkError,
    );

    await message.reply(
      "Unable to check your existing Discord link right now.",
    );

    return;
  }

  if (
    existingDiscordLink &&
    existingDiscordLink.wallet_address !==
      linkRecord.wallet_address
  ) {
    await createDiscordAbuseFlag(
      message,
      linkRecord.wallet_address,
      "multiple_wallets",
      "Discord account attempted to link a different Hedera wallet after already having an active wallet link.",
    );

    await message.reply(
      "This Discord account is already linked to another Hedera wallet.",
    );

    return;
  }

  const {
    data: existingWalletLink,
    error: walletLinkError,
  } =
    await supabase
      .from("discord_wallet_links")
      .select(
        "id, wallet_address, discord_user_id, discord_username, used",
      )
      .eq(
        "wallet_address",
        linkRecord.wallet_address,
      )
      .eq("used", true)
      .order("created_at", {
        ascending: false,
      })
      .limit(1)
      .maybeSingle();

  if (walletLinkError) {
    console.error(
      "Existing wallet link lookup error:",
      walletLinkError,
    );

    await message.reply(
      "Unable to check the wallet's existing Discord link right now.",
    );

    return;
  }

  if (
    existingWalletLink &&
    existingWalletLink.discord_user_id &&
    existingWalletLink.discord_user_id !==
      discordUserId
  ) {
    await createDiscordAbuseFlag(
      message,
      linkRecord.wallet_address,
      "multiple_discord_accounts",
      "Discord account attempted to link a Hedera wallet that is already linked to another Discord account.",
    );

    await message.reply(
      "This Hedera wallet is already linked to another Discord account.",
    );

    return;
  }

  const {
    data: consumedLink,
    error: consumeError,
  } =
    await supabase
      .from("discord_wallet_links")
      .update({
        used: true,
        discord_user_id:
          discordUserId,
        discord_username:
          discordUsername,
      })
      .eq(
        "id",
        linkRecord.id,
      )
      .eq("used", false)
      .select(
        "id, wallet_address, discord_user_id, discord_username",
      )
      .maybeSingle();

  if (consumeError) {
    console.error(
      "Discord wallet-link consume error:",
      consumeError,
    );

    await message.reply(
      "Unable to complete wallet linking right now. Please try again.",
    );

    return;
  }

  if (!consumedLink) {
    await message.reply(
      "This linking code was already used. Please generate a new code.",
    );

    return;
  }

  await message.reply(
    [
      "✅ **Wallet linked successfully!**",
      "",
      `Hedera wallet: \`${consumedLink.wallet_address}\``,
      `Discord: \`${discordUsername}\``,
      "",
      "Your Discord account is now connected to Hedera Quest.",
    ].join("\n"),
  );

  console.log(
    `[LINKED] Discord ${discordUsername} (${discordUserId}) -> ${consumedLink.wallet_address}`,
  );
}

/*
|--------------------------------------------------------------------------
| XP / STATS
|--------------------------------------------------------------------------
*/

async function showXP(message) {
  const discordUserId =
    message.author.id;

  const discordUsername =
    message.author.username;

  const {
    data: linkRecord,
    error: linkError,
  } =
    await supabase
      .from("discord_wallet_links")
      .select(
        "wallet_address, discord_user_id, discord_username, used",
      )
      .eq(
        "discord_user_id",
        discordUserId,
      )
      .eq("used", true)
      .order("created_at", {
        ascending: false,
      })
      .limit(1)
      .maybeSingle();

  if (linkError) {
    console.error(
      "Discord XP profile lookup error:",
      linkError,
    );

    await message.reply(
      "Unable to load your Hedera Quest stats right now. Please try again.",
    );

    return;
  }

  if (
    !linkRecord ||
    !linkRecord.wallet_address
  ) {
    await message.reply(
      [
        "🐧 **Hedera Quest**",
        "",
        "Your Discord account is not linked to a Hedera wallet yet.",
        "",
        "Use the linking code from Hedera Quest and run:",
        "`!link ABC123`",
      ].join("\n"),
    );

    return;
  }

  const {
    data: user,
    error: userLookupError,
  } =
    await supabase
      .from("users")
      .select(
        "wallet_address, username, xp, level, reputation",
      )
      .eq(
        "wallet_address",
        linkRecord.wallet_address,
      )
      .maybeSingle();

  if (userLookupError) {
    console.error(
      "Hedera Quest user stats lookup error:",
      userLookupError,
    );

    await message.reply(
      "Unable to load your Hedera Quest stats right now. Please try again.",
    );

    return;
  }

  if (!user) {
    await message.reply(
      "Your linked wallet could not be found in Hedera Quest.",
    );

    return;
  }

  const xp =
    Number(user.xp) || 0;

  const level =
    Number(user.level) ||
    getLevelFromXP(xp);

  const reputation =
    Number(user.reputation) || 0;

  await message.reply(
    [
      "🐧 **Your Hedera Quest Stats**",
      "",
      `👤 Discord: **${discordUsername}**`,
      `💎 XP: **${xp}**`,
      `🏆 Level: **${level}**`,
      `⭐ Reputation: **${reputation}**`,
      "",
      `Wallet: \`${user.wallet_address}\``,
    ].join("\n"),
  );

  console.log(
    `[STATS] ${discordUsername} (${user.wallet_address}) | XP: ${xp} | Level: ${level} | Reputation: ${reputation}`,
  );
}

async function showRank(message) {
  const discordUserId =
    message.author.id;

  const {
    data: linkRecord,
    error: linkError,
  } =
    await supabase
      .from("discord_wallet_links")
      .select(
        "wallet_address, discord_user_id, discord_username, used",
      )
      .eq(
        "discord_user_id",
        discordUserId,
      )
      .eq("used", true)
      .order("created_at", {
        ascending: false,
      })
      .limit(1)
      .maybeSingle();

  if (linkError) {
    console.error(
      "Discord rank wallet lookup error:",
      linkError,
    );

    await message.reply(
      "Unable to load the leaderboard right now. Please try again.",
    );

    return;
  }

  if (
    !linkRecord ||
    !linkRecord.wallet_address
  ) {
    await message.reply(
      [
        "🐧 **Hedera Quest Leaderboard**",
        "",
        "Your Discord account is not linked to a Hedera wallet yet.",
        "",
        "Link your wallet first, then use `!rank` again.",
      ].join("\n"),
    );

    return;
  }

  const {
    data: users,
    error: usersError,
  } =
    await supabase
      .from("users")
      .select(
        "wallet_address, username, xp, level, reputation",
      )
      .order("xp", {
        ascending: false,
      })
      .order("reputation", {
        ascending: false,
      })
      .order("created_at", {
        ascending: true,
      });

  if (usersError) {
    console.error(
      "Leaderboard lookup error:",
      usersError,
    );

    await message.reply(
      "Unable to load the leaderboard right now. Please try again.",
    );

    return;
  }

  if (
    !users ||
    users.length === 0
  ) {
    await message.reply(
      "🐧 **Hedera Quest Leaderboard**\n\nNo players are ranked yet.",
    );

    return;
  }

  const rankedUsers =
    users.map(
      (user, index) => ({
        ...user,
        rank: index + 1,
        xp:
          Number(user.xp) || 0,
        level:
          Number(user.level) ||
          getLevelFromXP(
            Number(user.xp) || 0,
          ),
        reputation:
          Number(user.reputation) ||
          0,
      }),
    );

  const currentUserIndex =
    rankedUsers.findIndex(
      (user) =>
        user.wallet_address ===
        linkRecord.wallet_address,
    );

  if (currentUserIndex === -1) {
    await message.reply(
      "Your linked wallet was not found in the Hedera Quest leaderboard.",
    );

    return;
  }

  const currentUser =
    rankedUsers[currentUserIndex];

  const topUsers =
    rankedUsers.slice(0, 10);

  const leaderboardLines =
    topUsers.map((user) => {
      let medal =
        `${user.rank}.`;

      if (user.rank === 1) {
        medal = "🥇";
      } else if (user.rank === 2) {
        medal = "🥈";
      } else if (user.rank === 3) {
        medal = "🥉";
      }

      const displayName =
        user.username ||
        `Pengu_${user.wallet_address.slice(-4)}`;

      return `${medal} **${displayName}** — ${user.xp} XP · Level ${user.level}`;
    });

  const userAlreadyInTopTen =
    currentUser.rank <= 10;

  const response = [
    "🏆 **Hedera Quest Leaderboard**",
    "",
    ...leaderboardLines,
    "",
    `📍 **Your Rank:** #${currentUser.rank}`,
    `💎 **Your XP:** ${currentUser.xp}`,
    `🏆 **Your Level:** ${currentUser.level}`,
  ];

  if (!userAlreadyInTopTen) {
    response.push(
      "",
      "Keep going! You need more XP to climb the leaderboard.",
    );
  }

  await message.reply(
    response.join("\n"),
  );

  console.log(
    `[RANK] ${message.author.username} (${currentUser.wallet_address}) | Rank: #${currentUser.rank} | XP: ${currentUser.xp}`,
  );
}

/*
|--------------------------------------------------------------------------
| ADMIN / MODERATOR CONTROLS
|--------------------------------------------------------------------------
*/

const ADMIN_ROLES = {
  ADMIN: "admin",
  MODERATOR: "moderator",
};

async function getDiscordAdminRecord(
  discordUserId,
) {
  const {
    data,
    error,
  } = await supabase
    .from("discord_admins")
    .select(
      "id, discord_user_id, discord_username, role, created_at",
    )
    .eq(
      "discord_user_id",
      discordUserId,
    )
    .maybeSingle();

  if (error) {
    console.error(
      "Discord admin lookup error:",
      error,
    );

    return {
      record: null,
      error: true,
    };
  }

  return {
    record: data || null,
    error: false,
  };
}

async function isDiscordAdmin(
  discordUserId,
) {
  const result =
    await getDiscordAdminRecord(
      discordUserId,
    );

  return (
    !result.error &&
    result.record &&
    result.record.role ===
      ADMIN_ROLES.ADMIN
  );
}

async function isDiscordModerator(
  discordUserId,
) {
  const result =
    await getDiscordAdminRecord(
      discordUserId,
    );

  return (
    !result.error &&
    result.record &&
    (
      result.record.role ===
        ADMIN_ROLES.ADMIN ||
      result.record.role ===
        ADMIN_ROLES.MODERATOR
    )
  );
}

function hasDiscordAdministratorPermission(
  message,
) {
  if (!message.guild) {
    return false;
  }

  const member =
    message.member;

  if (!member) {
    return false;
  }

  return member.permissions.has(
    PermissionsBitField.Flags.Administrator,
  );
}

function hasDiscordManageGuildPermission(
  message,
) {
  if (!message.guild) {
    return false;
  }

  const member =
    message.member;

  if (!member) {
    return false;
  }

  return member.permissions.has(
    PermissionsBitField.Flags.ManageGuild,
  );
}

async function requireAdmin(
  message,
) {
  const databaseAdmin =
    await isDiscordAdmin(
      message.author.id,
    );

  if (
    databaseAdmin ||
    hasDiscordAdministratorPermission(
      message,
    )
  ) {
    return true;
  }

  await message.reply(
    "⛔ You do not have administrator access.",
  );

  return false;
}

async function requireModerator(
  message,
) {
  const databaseModerator =
    await isDiscordModerator(
      message.author.id,
    );

  if (
    databaseModerator ||
    hasDiscordManageGuildPermission(
      message,
    ) ||
    hasDiscordAdministratorPermission(
      message,
    )
  ) {
    return true;
  }

  await message.reply(
    "⛔ You do not have moderator access.",
  );

  return false;
}

function extractMentionedMember(
  message,
) {
  if (
    !message.mentions ||
    message.mentions.members.size === 0
  ) {
    return null;
  }

  return message.mentions.members.first();
}

async function addDiscordAdmin(
  message,
  targetMember,
  role,
) {
  if (
    role !== ADMIN_ROLES.ADMIN &&
    role !== ADMIN_ROLES.MODERATOR
  ) {
    await message.reply(
      "⛔ Role must be `admin` or `moderator`.",
    );

    return;
  }

  const {
    data: existing,
    error: lookupError,
  } =
    await supabase
      .from("discord_admins")
      .select(
        "id, discord_user_id, discord_username, role",
      )
      .eq(
        "discord_user_id",
        targetMember.id,
      )
      .maybeSingle();

  if (lookupError) {
    console.error(
      "Admin record lookup error:",
      lookupError,
    );

    await message.reply(
      "Unable to check the admin record right now.",
    );

    return;
  }

  if (existing) {
    const {
      error: updateError,
    } =
      await supabase
        .from("discord_admins")
        .update({
          discord_username:
            targetMember.user.username,
          role,
        })
        .eq(
          "discord_user_id",
          targetMember.id,
        );

    if (updateError) {
      console.error(
        "Admin record update error:",
        updateError,
      );

      await message.reply(
        "Unable to update this admin record right now.",
      );

      return;
    }

    await message.reply(
      `✅ **Admin access updated**\n\n${targetMember.user.tag} → **${role}**`,
    );

    console.log(
      `[ADMIN] ${message.author.username} updated ${targetMember.user.username} -> ${role}`,
    );

    return;
  }

  const {
    error: insertError,
  } =
    await supabase
      .from("discord_admins")
      .insert({
        discord_user_id:
          targetMember.id,
        discord_username:
          targetMember.user.username,
        role,
      });

  if (insertError) {
    console.error(
      "Admin record insert error:",
      insertError,
    );

    await message.reply(
      "Unable to add this admin record right now.",
    );

    return;
  }

  await message.reply(
    `✅ **Admin access granted**\n\n${targetMember.user.tag} → **${role}**`,
  );

  console.log(
    `[ADMIN] ${message.author.username} added ${targetMember.user.username} -> ${role}`,
  );
}

async function removeDiscordAdmin(
  message,
  targetMember,
) {
  const {
    data: existing,
    error: lookupError,
  } =
    await supabase
      .from("discord_admins")
      .select(
        "id, discord_user_id, discord_username, role",
      )
      .eq(
        "discord_user_id",
        targetMember.id,
      )
      .maybeSingle();

  if (lookupError) {
    console.error(
      "Admin removal lookup error:",
      lookupError,
    );

    await message.reply(
      "Unable to check this admin record right now.",
    );

    return;
  }

  if (!existing) {
    await message.reply(
      `ℹ️ ${targetMember.user.tag} does not have database admin/moderator access.`,
    );

    return;
  }

  const {
    error: deleteError,
  } =
    await supabase
      .from("discord_admins")
      .delete()
      .eq(
        "discord_user_id",
        targetMember.id,
      );

  if (deleteError) {
    console.error(
      "Admin removal error:",
      deleteError,
    );

    await message.reply(
      "Unable to remove this admin record right now.",
    );

    return;
  }

  await message.reply(
    `✅ **Admin access removed**\n\n${targetMember.user.tag}`,
  );

  console.log(
    `[ADMIN] ${message.author.username} removed admin access from ${targetMember.user.username}`,
  );
}

async function showAdminList(
  message,
) {
  const {
    data: admins,
    error,
  } = await supabase
    .from("discord_admins")
    .select(
      "discord_user_id, discord_username, role, created_at",
    )
    .order("created_at", {
      ascending: true,
    });

  if (error) {
    console.error(
      "Admin list lookup error:",
      error,
    );

    await message.reply(
      "Unable to load the admin list right now.",
    );

    return;
  }

  if (
    !admins ||
    admins.length === 0
  ) {
    await message.reply(
      [
        "🛡️ **Hedera Quest Admins**",
        "",
        "No database admins or moderators are configured yet.",
      ].join("\n"),
    );

    return;
  }

  const lines =
    admins.map(
      (admin, index) =>
        `${index + 1}. **${
          admin.discord_username ||
          admin.discord_user_id
        }** — ${admin.role}`,
    );

  await message.reply(
    [
      "🛡️ **Hedera Quest Admins**",
      "",
      ...lines,
      "",
      `Total: **${admins.length}**`,
    ].join("\n"),
  );
}

async function showAdminHelp(
  message,
) {
  await message.reply(
    [
      "🛡️ **Hedera Quest Admin Controls**",
      "",
      "`!admin` — Show this panel",
      "`!admin list` — Show admins/moderators",
      "`!admin add @user admin` — Add admin",
      "`!admin add @user moderator` — Add moderator",
      "`!admin remove @user` — Remove access",
      "`!admin quests` — Show active quests",
      "`!admin users` — Show total users",
      "`!admin abuse` — Show active abuse flags",
      "`!admin abuse all` — Show all abuse flags",
      "`!admin abuse resolve <flag_id>` — Resolve abuse flag",
      "",
      "🔐 Add/remove/resolve access requires Discord Administrator permission or database admin access.",
      "🛡️ Abuse flag viewing is available to admins and moderators.",
    ].join("\n"),
  );
}

async function showAdminQuests(
  message,
) {
  const {
    quests,
    error,
  } =
    await getActiveDiscordQuests();

  if (error) {
    await message.reply(
      "Unable to load active quests right now.",
    );

    return;
  }

  if (!quests.length) {
    await message.reply(
      "🎯 There are no active quests.",
    );

    return;
  }

  const lines =
    quests.map(
      (quest, index) =>
        `${index + 1}. **${quest.quest_name}** — ${quest.quest_type} · Target: ${quest.target_value} · Reward: +${quest.xp_reward} XP`,
    );

  await message.reply(
    [
      "🎯 **Active Discord Quests**",
      "",
      ...lines,
    ].join("\n"),
  );
}

async function showAdminUsers(
  message,
) {
  const {
    count,
    error,
  } = await supabase
    .from("users")
    .select("id", {
      count: "exact",
      head: true,
    });

  if (error) {
    console.error(
      "Admin user-count lookup error:",
      error,
    );

    await message.reply(
      "Unable to load the user count right now.",
    );

    return;
  }

  await message.reply(
    [
      "👥 **Hedera Quest Users**",
      "",
      `Total registered users: **${Number(count) || 0}**`,
    ].join("\n"),
  );
}

/*
|--------------------------------------------------------------------------
| ANTI-ABUSE ADMIN CONTROLS
|--------------------------------------------------------------------------
*/

function formatAbuseFlagDate(dateValue) {
  if (!dateValue) {
    return "Unknown";
  }

  const date = new Date(dateValue);

  if (Number.isNaN(date.getTime())) {
    return "Unknown";
  }

  return date.toLocaleString("en-US", {
    timeZone: "Asia/Karachi",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function truncateAbuseReason(reason, maxLength = 220) {
  const text = String(reason || "No reason provided");

  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength - 3)}...`;
}

async function showAdminAbuseFlags(
  message,
  showAll = false,
) {
  let query = supabase
    .from("discord_abuse_flags")
    .select(
      "id, discord_user_id, discord_username, wallet_address, flag_type, reason, status, created_at, resolved_at",
    )
    .order("created_at", {
      ascending: false,
    })
    .limit(10);

  if (!showAll) {
    query = query.eq(
      "status",
      "active",
    );
  }

  const {
    data: flags,
    error,
  } = await query;

  if (error) {
    console.error(
      "Abuse flags lookup error:",
      error,
    );

    await message.reply(
      "Unable to load abuse flags right now.",
    );

    return;
  }

  if (!flags || flags.length === 0) {
    await message.reply(
      showAll
        ? "🛡️ No abuse flags found."
        : "🛡️ No active abuse flags found.",
    );

    return;
  }

  const title = showAll
    ? "🛡️ **Abuse Flags — All**"
    : "🛡️ **Abuse Flags — Active**";

  const lines = [title, ""];

  for (const flag of flags) {
    const username =
      flag.discord_username ||
      flag.discord_user_id ||
      "Unknown user";

    const wallet =
      flag.wallet_address ||
      "No wallet";

    const status =
      flag.status || "unknown";

    const reason =
      truncateAbuseReason(
        flag.reason,
      );

    lines.push(
      `**ID:** \`${flag.id}\``,
      `👤 **User:** ${username}`,
      `⚠️ **Type:** ${flag.flag_type}`,
      `💼 **Wallet:** \`${wallet}\``,
      `📌 **Status:** ${status}`,
      `📝 **Reason:** ${reason}`,
      `🕒 **Created:** ${formatAbuseFlagDate(flag.created_at)}`,
    );

    if (flag.resolved_at) {
      lines.push(
        `✅ **Resolved:** ${formatAbuseFlagDate(flag.resolved_at)}`,
      );
    }

    lines.push("");
  }

  if (showAll) {
    lines.push(
      "Use `!admin abuse resolve <flag_id>` to resolve an active flag.",
    );
  } else {
    lines.push(
      "Use `!admin abuse all` to include resolved flags.",
    );
  }

  let response = lines.join("\n");

  if (response.length > 1950) {
    response =
      response.slice(0, 1940) +
      "\n\n...More flags are available in Supabase.";
  }

  await message.reply(response);

  console.log(
    `[ABUSE ADMIN] ${message.author.username} viewed ${
      showAll ? "all" : "active"
    } abuse flags | Count: ${flags.length}`,
  );
}

async function resolveDiscordAbuseFlag(
  message,
  flagId,
) {
  const normalizedFlagId =
    String(flagId || "").trim();

  if (!normalizedFlagId) {
    await message.reply(
      "Usage: `!admin abuse resolve <flag_id>`",
    );

    return;
  }

  const {
    data: flag,
    error: lookupError,
  } =
    await supabase
      .from("discord_abuse_flags")
      .select(
        "id, discord_username, flag_type, status",
      )
      .eq(
        "id",
        normalizedFlagId,
      )
      .maybeSingle();

  if (lookupError) {
    console.error(
      "Abuse flag lookup error:",
      lookupError,
    );

    await message.reply(
      "Unable to find that abuse flag right now.",
    );

    return;
  }

  if (!flag) {
    await message.reply(
      "❌ Abuse flag not found. Please use the full flag ID shown in `!admin abuse`.",
    );

    return;
  }

  if (flag.status === "resolved") {
    await message.reply(
      `ℹ️ This abuse flag is already resolved.\n\nID: \`${flag.id}\``,
    );

    return;
  }

  const {
    data: updatedFlag,
    error: updateError,
  } =
    await supabase
      .from("discord_abuse_flags")
      .update({
        status: "resolved",
        resolved_at:
          new Date().toISOString(),
      })
      .eq(
        "id",
        normalizedFlagId,
      )
      .eq(
        "status",
        "active",
      )
      .select(
        "id, discord_username, flag_type, status, resolved_at",
      )
      .maybeSingle();

  if (updateError) {
    console.error(
      "Abuse flag resolve error:",
      updateError,
    );

    await message.reply(
      "Unable to resolve this abuse flag right now.",
    );

    return;
  }

  if (!updatedFlag) {
    await message.reply(
      "This abuse flag could not be resolved. It may already have been resolved.",
    );

    return;
  }

  await message.reply(
    [
      "✅ **Abuse Flag Resolved**",
      "",
      `ID: \`${updatedFlag.id}\``,
      `👤 User: **${updatedFlag.discord_username || "Unknown"}**`,
      `⚠️ Type: **${updatedFlag.flag_type}**`,
      `🛡️ Status: **${updatedFlag.status}**`,
    ].join("\n"),
  );

  console.log(
    `[ABUSE RESOLVED] ${message.author.username} resolved flag ${updatedFlag.id} | ${updatedFlag.flag_type}`,
  );
}

/*
|--------------------------------------------------------------------------
| ADMIN COMMAND HANDLER
|--------------------------------------------------------------------------
*/

async function handleAdminCommand(
  message,
  content,
) {
  const parts =
    content.split(/\s+/);

  const subCommand =
    (
      parts[1] || ""
    ).toLowerCase();

  if (!subCommand) {
    await showAdminHelp(message);
    return;
  }

  if (
    subCommand === "list"
  ) {
    if (
      !(await requireModerator(
        message,
      ))
    ) {
      return;
    }

    await showAdminList(
      message,
    );

    return;
  }

  if (
    subCommand === "quests"
  ) {
    if (
      !(await requireModerator(
        message,
      ))
    ) {
      return;
    }

    await showAdminQuests(
      message,
    );

    return;
  }

  if (
    subCommand === "users"
  ) {
    if (
      !(await requireModerator(
        message,
      ))
    ) {
      return;
    }

    await showAdminUsers(
      message,
    );

    return;
  }

  if (
    subCommand === "abuse"
  ) {
    const abuseAction =
      (
        parts[2] || ""
      ).toLowerCase();

    if (!abuseAction) {
      if (
        !(await requireModerator(
          message,
        ))
      ) {
        return;
      }

      await showAdminAbuseFlags(
        message,
        false,
      );

      return;
    }

    if (
      abuseAction === "all"
    ) {
      if (
        !(await requireModerator(
          message,
        ))
      ) {
        return;
      }

      await showAdminAbuseFlags(
        message,
        true,
      );

      return;
    }

    if (
      abuseAction === "resolve"
    ) {
      if (
        !(await requireAdmin(
          message,
        ))
      ) {
        return;
      }

      const flagId =
        parts[3] || "";

      if (!flagId) {
        await message.reply(
          "Usage: `!admin abuse resolve <flag_id>`",
        );

        return;
      }

      await resolveDiscordAbuseFlag(
        message,
        flagId,
      );

      return;
    }

    await message.reply(
      [
        "⛔ Unknown abuse command.",
        "",
        "`!admin abuse` — Active flags",
        "`!admin abuse all` — All flags",
        "`!admin abuse resolve <flag_id>` — Resolve flag",
      ].join("\n"),
    );

    return;
  }

  
  if (subCommand === "campaign") {
    if (!(await requireModerator(message))) {
      return;
    }

    const campaignAction = (parts[2] || "").toLowerCase();

    
    if (campaignAction === "stats") {
      if (!(await requireAdmin(message))) {
        return;
      }

      const roleIds = {
        freeMint: CAMPAIGN_ROLE_IDS.freeMint,
        og: CAMPAIGN_ROLE_IDS.og,
        wl: CAMPAIGN_ROLE_IDS.whitelist,
      };

      const caps = {
        freeMint: CAMPAIGN_FREE_MINT_CAP,
        og: 400,
        wl: 500,
      };

      try {
        await message.guild.members.fetch();

        const countRole = (roleId) => {
          const role = message.guild.roles.cache.get(roleId);
          return role ? role.members.size : 0;
        };

        const freeMintRoleCount = countRole(roleIds.freeMint);
        const ogRoleCount = countRole(roleIds.og);
        const wlRoleCount = countRole(roleIds.wl);

        const { count: dbAwardCount, error } = await supabase
          .from("discord_campaign_free_mint_awards")
          .select("*", { count: "exact", head: true })
          .in("status", ["selected", "confirmed"]);

        if (error) throw error;

        const freeMintCommitted = Math.max(
          freeMintRoleCount,
          dbAwardCount || 0
        );

        const campaigns = [
          {
            name: "🎁 Free Mint",
            count: freeMintCommitted,
            cap: caps.freeMint,
            discordCount: freeMintRoleCount,
            dbCount: dbAwardCount || 0,
          },
          {
            name: "👑 OG Rebel",
            count: ogRoleCount,
            cap: caps.og,
          },
          {
            name: "⭐ Pengu-List (WL)",
            count: wlRoleCount,
            cap: caps.wl,
          },
        ];

        const lines = campaigns.map((campaign) => {
          const remaining = Math.max(0, campaign.cap - campaign.count);
          const percentage = Math.min(
            100,
            Math.round((campaign.count / campaign.cap) * 100)
          );

          const barFilled = Math.round(percentage / 10);
          const bar = "█".repeat(barFilled) + "░".repeat(10 - barFilled);

          return [
            `**${campaign.name}**`,
            `\`${bar}\` ${percentage}%`,
            `Slots: **${campaign.count}/${campaign.cap}**`,
            `Remaining: **${remaining}**`,
            remaining === 0 ? "Status: ⛔ SOLD OUT" : "Status: ✅ Available",
            ...(campaign.discordCount !== undefined
              ? [
                  `Discord role members: ${campaign.discordCount}`,
                  `Database awards: ${campaign.dbCount}`,
                ]
              : []),
          ].join("\n");
        });

        const uniqueCampaignMembers = new Set();

        for (const roleId of Object.values(roleIds)) {
          const role = message.guild.roles.cache.get(roleId);

          if (role) {
            for (const member of role.members.values()) {
              uniqueCampaignMembers.add(member.id);
            }
          }
        }

        await message.reply({
          content: [
            "📊 **Pengu Rebels Campaign Statistics**",
            "",
            ...lines,
            "",
            `**Total unique campaign members:** ${uniqueCampaignMembers.size}`,
          ].join("\n"),
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        console.error("[CAMPAIGN] Stats failed:", error);

        await message.reply(
          "Could not load campaign stats. Check the bot permissions and console logs."
        );
      }

      return;
    }

    if (campaignAction === "missions") {
      const { data, error } = await supabase
        .from("discord_campaign_missions")
        .select("mission_key, mission_name, difficulty, is_active")
        .order("id", { ascending: true });

      if (error) {
        console.error("[CAMPAIGN] Missions lookup failed:", error);
        await message.reply("Campaign missions could not be loaded.");
        return;
      }

      if (!data?.length) {
        await message.reply("No campaign missions were found.");
        return;
      }

      const lines = data.map((mission) =>
        `• \`${mission.mission_key}\` — ${mission.mission_name} (${mission.difficulty}) ${mission.is_active ? "✅" : "⏸️"}`
      );

      await message.reply({
        content: `**Pengu Rebels Campaign Missions**\n${lines.join("\n")}`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    if (!(await requireAdmin(message))) {
  return;
}

    if (campaignAction === "complete") {
      const targetMember = extractMentionedMember(message);
      const missionKey = parts[3 + (message.mentions.members.size ? 1 : 0)];

      if (!targetMember || !missionKey) {
        await message.reply(
          "Usage: `!admin campaign complete @member <mission_key>`"
        );
        return;
      }

      const link = await getCampaignWallet(targetMember.id);

      if (!link) {
        await message.reply(
          "This member has no linked Hedera wallet. They must link a wallet first."
        );
        return;
      }

      const { data: mission, error: missionError } = await supabase
        .from("discord_campaign_missions")
        .select("mission_key, is_active")
        .eq("mission_key", missionKey)
        .maybeSingle();

      if (missionError || !mission || !mission.is_active) {
        await message.reply("The mission key is invalid or the mission is inactive.");
        return;
      }

      const { error } = await supabase
        .from("discord_campaign_mission_completions")
        .insert({
          discord_user_id: targetMember.id,
          discord_username: targetMember.user.username,
          wallet_address: link.wallet_address,
          mission_key: missionKey,
          completed_by_discord_user_id: message.author.id,
        });

      if (error?.code === "23505") {
        await message.reply("This mission has already been marked as completed for this member.");
        return;
      }

      if (error) {
        console.error("[CAMPAIGN] Mission completion failed:", error);
        await message.reply("The mission completion could not be saved.");
        return;
      }

      // Automatically sync campaign roles after mission completion.
        try {
          const updatedProgress = await getCampaignProgress(
            targetMember.id,
            link.wallet_address,
          );

          await syncCampaignRoles(
            message.guild,
            targetMember.id,
            updatedProgress,
          );
        } catch (campaignError) {
          console.error(
            "[CAMPAIGN] Mission role sync failed:",
            campaignError,
          );
      }

      await message.reply(
        `✅ Mission \`${missionKey}\` was marked as completed for ${targetMember}.`
      );
      return;
    }


    if (campaignAction === "sync") {
      if (!(await requireAdmin(message))) {
        return;
      }

      const targetMember = extractMentionedMember(message);

      if (!targetMember) {
        await message.reply(
          "Usage: `!admin campaign sync @member`"
        );
        return;
      }

      const link = await getCampaignWallet(targetMember.id);

      if (!link) {
        await message.reply(
          "The member's linked wallet was not found."
        );
        return;
      }

      let progress;

      try {
        progress = await getCampaignProgress(
          targetMember.id,
          link.wallet_address
        );
      } catch (error) {
        console.error(
          "[CAMPAIGN] Free Mint recovery progress failed:",
          error
        );

        await message.reply(
          "Could not fetch campaign progress. Check the console logs."
        );
        return;
      }

      if (!["selected", "confirmed"].includes(progress.awardStatus)) {
        await message.reply(
          "The member's Free Mint award has not been selected or confirmed. No new award was created."
        );
        return;
      }

      try {
        const role = message.guild.roles.cache.get(
          CAMPAIGN_ROLE_IDS.freeMint
        );

        if (!role) {
          await message.reply(
            "The Free Mint role was not found. Check the role ID."
          );
          return;
        }

        const member = await message.guild.members.fetch(
          targetMember.id
        );

        if (!member.roles.cache.has(role.id)) {
          await member.roles.add(
            role,
            "Pengu Rebels Free Mint role recovery"
          );
        }

        const refreshedMember = await message.guild.members.fetch(
          targetMember.id
        );

        if (!refreshedMember.roles.cache.has(role.id)) {
          await message.reply(
            "Role assignment could not be verified. Check the bot permissions and role hierarchy."
          );
          return;
        }

        await message.reply(
          `✅ ${targetMember} 's Free Mint role has been verified. Existing award status: **${progress.awardStatus}**.`
        );
      } catch (error) {
        console.error(
          "[CAMPAIGN] Free Mint role recovery failed:",
          error
        );

        await message.reply(
          "Could not restore the Free Mint role. Check the bot permissions, role hierarchy, and console logs."
        );
      }

      return;
    }

    if (campaignAction === "select") {
      if (!(await requireAdmin(message))) {
        return;
      }

      const targetMember = extractMentionedMember(message);

      if (!targetMember) {
        await message.reply(
          "Usage: `!admin campaign select @member [notes]`"
        );
        return;
      }

      const link = await getCampaignWallet(targetMember.id);

      if (!link) {
        await message.reply("The member's linked wallet was not found.");
        return;
      }

      const progress = await getCampaignProgress(
        targetMember.id,
        link.wallet_address
      );

      if (!campaignRequirementMet(progress, "freeMint")) {
        await message.reply(
          "The member does not yet meet the Free Mint criteria. Ask them to check their progress with `!campaign`."
        );
        return;
      }

      const notes = content
        .replace(/^!admin\s+campaign\s+select\s+<@!?\d+>\s*/i, "")
        .trim();

      const { data, error } = await supabase.rpc(
        "select_discord_campaign_free_mint_winner",
        {
          p_discord_user_id: targetMember.id,
          p_discord_username: targetMember.user.username,
          p_wallet_address: link.wallet_address,
          p_selected_by_discord_user_id: message.author.id,
          p_notes: notes || null,
          p_cap: CAMPAIGN_FREE_MINT_CAP,
        }
      );

      if (error) {
        console.error("[CAMPAIGN] Free Mint selection failed:", error);
        await message.reply(
          "Free Mint selection failed. Check that the Supabase RPC SQL function has been created."
        );
        return;
      }

      const result = Array.isArray(data) ? data[0] : data;

      if (!result?.success) {
        await message.reply(
          result?.reason === "cap_reached"
            ? "⛔ The 300 Free Mint award limit has been reached."
            : "Could not select the Free Mint award. Check the member's status and existing award."
        );
        return;
      }

      
      const updatedProgress = await getCampaignProgress(
        targetMember.id,
        link.wallet_address
      );

      let freeMintRoleAssigned = false;

      try {
        await syncCampaignRoles(
          message.guild,
          targetMember.id,
          updatedProgress
        );

        const refreshedMember = await message.guild.members.fetch(
          targetMember.id
        );

        freeMintRoleAssigned = refreshedMember.roles.cache.has(
          CAMPAIGN_ROLE_IDS.freeMint
        );
      } catch (campaignError) {
        console.error(
          "[CAMPAIGN] Free Mint role sync failed:",
          campaignError
        );
      }

      if (!freeMintRoleAssigned) {
        await message.reply(
          `⚠️ ${targetMember} has been selected for Free Mint in the database, but the Discord role assignment could not be verified. Award count: ${result.current_count}/${CAMPAIGN_FREE_MINT_CAP}. An admin should check the role permissions.`
        );
        return;
      }

      await message.reply(
        `🎉 ${targetMember} has been selected for Free Mint and the role has been verified! Award count: ${result.current_count}/${CAMPAIGN_FREE_MINT_CAP}.`
      );
      return;
    }

    if (campaignAction === "awards") {
      if (!(await requireAdmin(message))) {
        return;
      }

      const { count, error } = await supabase
        .from("discord_campaign_free_mint_awards")
        .select("*", { count: "exact", head: true })
        .in("status", ["selected", "confirmed"]);

      if (error) {
        console.error("[CAMPAIGN] Award count failed:", error);
        await message.reply("Could not load the Free Mint award count.");
        return;
      }

      await message.reply(
        `🎁 Free Mint awards selected/confirmed: **${count || 0}/${CAMPAIGN_FREE_MINT_CAP}**`
      );
      return;
    }

     await message.reply(
      [
        "**Campaign admin commands**",
        "`!admin campaign select @member [notes]`",
        "`!admin campaign awards`",
        "`!admin campaign sync @member`",
        "`!admin campaign stats`",
      ].join("\n")
    );
    return;
  }

  if (
    subCommand === "add"
  ) {
    if (
      !(await requireAdmin(
        message,
      ))
    ) {
      return;
    }

    const targetMember =
      extractMentionedMember(
        message,
      );

    const role =
      (
        parts[3] || ""
      ).toLowerCase();

    if (!targetMember) {
      await message.reply(
        "Usage: `!admin add @user admin` or `!admin add @user moderator`",
      );

      return;
    }

    await addDiscordAdmin(
      message,
      targetMember,
      role,
    );

    return;
  }

  if (
    subCommand === "remove"
  ) {
    if (
      !(await requireAdmin(
        message,
      ))
    ) {
      return;
    }

    const targetMember =
      extractMentionedMember(
        message,
      );

    if (!targetMember) {
      await message.reply(
        "Usage: `!admin remove @user`",
      );

      return;
    }

    if (
      targetMember.id ===
      message.author.id
    ) {
      await message.reply(
        "⛔ You cannot remove your own admin access.",
      );

      return;
    }

    await removeDiscordAdmin(
      message,
      targetMember,
    );

    return;
  }

  await message.reply(
    "⛔ Unknown admin command. Use `!admin` to see available commands.",
  );
}

/*
|--------------------------------------------------------------------------
| PENGU REBELS CAMPAIGN
|--------------------------------------------------------------------------
*/

const CAMPAIGN_ROLE_IDS = {
  whitelist: "1546800152755568671",
  og: "1557678555297480744",
  freeMint: "1559966640681263246",
};

const CAMPAIGN_FREE_MINT_CAP = 300;

const CAMPAIGN_REQUIREMENTS = {
  whitelist: {
    level: 3,
    activeDays: 5,
    quests: 7,
  },

  og: {
    level: 8,
    activeDays: 14,
    quests: 12,
  },

  freeMint: {
    level: 10,
    activeDays: 21,
    quests: 20,
  },
};

function getPakistanDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );

  return `${values.year}-${values.month}-${values.day}`;
}

async function getCampaignWallet(discordUserId) {
  const { data, error } = await supabase
    .from("discord_wallet_links")
    .select("wallet_address, discord_user_id, discord_username, used, created_at")
    .eq("discord_user_id", discordUserId)
    .eq("used", true)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data?.wallet_address ? data : null;
}

async function recordCampaignActiveDay(message, walletAddress) {
  if (!message.guild || !walletAddress) return;

  const { error } = await supabase
    .from("discord_campaign_active_days")
    .upsert(
      {
        discord_user_id: message.author.id,
        discord_username: message.author.username,
        wallet_address: walletAddress,
        active_date: getPakistanDateString(),
      },
      {
        onConflict: "discord_user_id,active_date",
        ignoreDuplicates: true,
      },
    );

  if (error) throw error;
}



async function getCampaignProgress(
  discordUserId,
  walletAddress,
) {
  const [
    userResult,
    activeDaysResult,
    awardResult,
  ] = await Promise.all([
    supabase
      .from("users")
      .select("id, level, xp, wallet_address")
      .eq("wallet_address", walletAddress)
      .maybeSingle(),

    supabase
      .from("discord_campaign_active_days")
      .select("active_date", { count: "exact" })
      .eq("discord_user_id", discordUserId),

    supabase
      .from("discord_campaign_free_mint_awards")
      .select("status")
      .eq("discord_user_id", discordUserId)
      .maybeSingle(),
  ]);

  for (const result of [
    userResult,
    activeDaysResult,
    awardResult,
  ]) {
    if (result.error) throw result.error;
  }

  let completedQuestIds = new Set();

  if (userResult.data?.id) {
    const questResult = await supabase
      .from("quest_completions")
      .select("quest_id")
      .eq("user_id", userResult.data.id);

    if (questResult.error) throw questResult.error;

    completedQuestIds = new Set(
      (questResult.data || []).map((row) => row.quest_id),
    );
  }

  return {
    level: Number(userResult.data?.level) || 1,
    xp: Number(userResult.data?.xp) || 0,
    activeDays:
      Number(activeDaysResult.count) ||
      (activeDaysResult.data || []).length,
    quests: completedQuestIds.size,
    awardStatus: awardResult.data?.status || null,
  };
}

function campaignRequirementMet(progress, type) {
  const requirement = CAMPAIGN_REQUIREMENTS[type];

  if (!requirement) return false;

  return (
    progress.level >= requirement.level &&
    progress.activeDays >= requirement.activeDays &&
    progress.quests >= requirement.quests
  );
}


function makeCampaignProgressBar(percentage) {
  const filled = Math.round(percentage / 10);

  return "█".repeat(filled) + "░".repeat(10 - filled);
}

function getCampaignPercentage(used, cap) {
  if (!cap || cap <= 0) return 0;

  return Math.min(
    100,
    Math.round((used / cap) * 100),
  );
}


async function syncCampaignRoles(guild, discordUserId, progress) {
  if (!guild) return;

  try {
    const member = await guild.members.fetch(discordUserId);
    const rolesToAdd = [];

    if (campaignRequirementMet(progress, "whitelist")) {
      rolesToAdd.push(CAMPAIGN_ROLE_IDS.whitelist);
    }

    if (campaignRequirementMet(progress, "og")) {
      rolesToAdd.push(CAMPAIGN_ROLE_IDS.og);
    }

    if (["selected", "confirmed"].includes(progress.awardStatus)) {
      rolesToAdd.push(CAMPAIGN_ROLE_IDS.freeMint);
    }

    for (const roleId of rolesToAdd) {
      const role = guild.roles.cache.get(roleId);

      if (!role) {
        console.error(
          `[CAMPAIGN] Role ${roleId} was not found in guild ${guild.id}.`
        );
        continue;
      }

      if (!member.roles.cache.has(roleId)) {
        await member.roles.add(
          role,
          "Pengu Rebels campaign eligibility"
        );
      }
    }
  } catch (error) {
    console.error(
      `[CAMPAIGN] Role sync failed for Discord user ${discordUserId}:`,
      error
    );
  }
}

async function showCampaignStatus(message) {
  try {
    const link = await getCampaignWallet(
      message.author.id,
    );

    if (!link) {
      await message.reply(
        "🔗 First, link your Hedera Quest wallet using `!link <code>`. A linked wallet is required to view campaign progress.",
      );
      return;
    }

    const progress = await getCampaignProgress(
      message.author.id,
      link.wallet_address,
    );

    const wl = campaignRequirementMet(
      progress,
      "whitelist",
    );

    const og = campaignRequirementMet(
      progress,
      "og",
    );

    const freeMint = campaignRequirementMet(
      progress,
      "freeMint",
    );

    await message.reply(
      [
        "🐧 **Pengu Rebels Campaign Progress**",
        "",
        `Level: **${progress.level}/10**`,
        `Active days: **${progress.activeDays}**`,
        `Hedera Quest completions: **${progress.quests}**`,
        "",
        `Pengu-List (WL): ${
          wl
            ? "✅ Eligible"
            : "⏳ Level 3, 5 active days, 7 completed quests required"
        }`,
        `OG Rebel: ${
          og
            ? "✅ Eligible"
            : "⏳ Level 8, 14 active days, 12 completed quests required"
        }`,
        `Free Mint: ${
          freeMint
            ? "✅ Criteria met; admin selection required"
            : "⏳ Level 10, 21 active days, 20 completed quests required"
        }`,
        `Award status: **${progress.awardStatus || "not selected"}**`,
        "",
        "Active days count only when an eligible message successfully earns XP.",
        "Free Mint winners are selected by an admin, subject to the 300-award cap.",
      ].join("\n"),
    );

    await syncCampaignRoles(
      message.guild,
      message.author.id,
      progress,
    );
  } catch (error) {
    console.error(
      "[CAMPAIGN] Status lookup failed:",
      error,
    );

    await message.reply(
      "Campaign status could not be loaded. Please try again in a little while.",
    );
  }
}


async function showPublicCampaignStats(message) {
  try {
    const guild = message.guild;

    if (!guild) return;

    await guild.members.fetch();

    const wlRole = guild.roles.cache.get(
      CAMPAIGN_ROLE_IDS.whitelist,
    );

    const ogRole = guild.roles.cache.get(
      CAMPAIGN_ROLE_IDS.og,
    );

    const freeMintRole = guild.roles.cache.get(
      CAMPAIGN_ROLE_IDS.freeMint,
    );

    if (!wlRole || !ogRole || !freeMintRole) {
      await message.reply(
        "Campaign stats are temporarily unavailable. Please try again later.",
      );
      return;
    }

    const { count: selectedAwards, error } = await supabase
      .from("discord_campaign_free_mint_awards")
      .select("discord_user_id", { count: "exact", head: true })
      .in("status", ["selected", "confirmed"]);

    if (error) throw error;

    const wlUsed = wlRole.members.size;
    const ogUsed = ogRole.members.size;
    const freeMintUsed = Math.max(
      freeMintRole.members.size,
      selectedAwards || 0,
    );

    const campaigns = [
      {
        name: "🟨 Free Mint",
        used: freeMintUsed,
        cap: CAMPAIGN_FREE_MINT_CAP,
      },
      {
        name: "🟪 OG Rebel",
        used: ogUsed,
        cap: 400,
      },
      {
        name: "🟦 Pengu-List (WL)",
        used: wlUsed,
        cap: 500,
      },
    ];

    const lines = [
      "🐧 **PENGU REBELS — CAMPAIGN PULSE**",
      "",
      "_Campaign allocation progress_",
      "",
    ];

    for (const campaign of campaigns) {
      const percentage = getCampaignPercentage(
        campaign.used,
        campaign.cap,
      );

      const bar = makeCampaignProgressBar(percentage);

      lines.push(
        `${campaign.name}`,
        `\`${bar}\` **${percentage}%**`,
        "",
      );
    }

    lines.push(
      "**🚀 Keep grinding to get your slot Rebels!**"
    );

    await message.reply(lines.join("\n"));
  } catch (error) {
    console.error(
      "[CAMPAIGN] Public stats failed:",
      error,
    );

    await message.reply(
      "Campaign stats could not be loaded right now. Please try again later.",
    );
  }
}

/*
|--------------------------------------------------------------------------
| DISCORD XP AWARD
|--------------------------------------------------------------------------
*/

async function awardDiscordXP(message) {
  const discordUserId =
    message.author.id;

  const discordUsername =
    message.author.username;

  const normalizedContent =
    normalizeMessageContent(
      message.content,
    );

  const eligible =
    await isMessageEligibleForXP(
      message,
    );

  if (!eligible) {
    return;
  }

  const {
    data: linkRecord,
    error: linkError,
  } =
    await supabase
      .from("discord_wallet_links")
      .select(
        "wallet_address, discord_user_id, discord_username, used, expires_at",
      )
      .eq(
        "discord_user_id",
        discordUserId,
      )
      .eq("used", true)
      .order("created_at", {
        ascending: false,
      })
      .limit(1)
      .maybeSingle();

  if (linkError) {
    console.error(
      "Discord XP wallet lookup error:",
      linkError,
    );

    return;
  }

  if (
    !linkRecord ||
    !linkRecord.wallet_address
  ) {
    console.log(
      `[XP] ${discordUsername} is not linked to a Hedera wallet.`,
    );

    return;
  }

  const cooldown =
    await hasDatabaseCooldown(
      discordUserId,
    );

  if (cooldown.error) {
    return;
  }

  if (cooldown.blocked) {
    console.log(
      `[XP BLOCKED] ${discordUsername} -> cooldown (${cooldown.remainingSeconds}s remaining)`,
    );

    return;
  }

  const {
    data: existingEvent,
    error: eventLookupError,
  } =
    await supabase
      .from("discord_xp_events")
      .select("id")
      .eq(
        "message_id",
        message.id,
      )
      .maybeSingle();

  if (eventLookupError) {
    console.error(
      "Discord XP event lookup error:",
      eventLookupError,
    );

    return;
  }

  if (existingEvent) {
    console.log(
      `[XP] Message ${message.id} was already processed.`,
    );

    return;
  }

  const {
    data: user,
    error: userLookupError,
  } =
    await supabase
      .from("users")
      .select(
        "id, wallet_address, xp, level, reputation",
      )
      .eq(
        "wallet_address",
        linkRecord.wallet_address,
      )
      .maybeSingle();

  if (userLookupError) {
    console.error(
      "Hedera Quest user lookup error:",
      userLookupError,
    );

    return;
  }

  if (!user) {
    console.error(
      `[XP] No Hedera Quest user found for wallet ${linkRecord.wallet_address}.`,
    );

    return;
  }

  /*
  |--------------------------------------------------------------------------
  | ATOMIC XP TRANSACTION
  |--------------------------------------------------------------------------
  */

  const {
    data: atomicResult,
    error: atomicError,
  } =
    await supabase.rpc(
      "award_discord_xp_atomic",
      {
        p_user_id: user.id,
        p_discord_user_id:
          discordUserId,
        p_discord_username:
          discordUsername,
        p_wallet_address:
          linkRecord.wallet_address,
        p_xp_amount:
          XP_PER_MESSAGE,
        p_message_id:
          message.id,
        p_guild_id:
          message.guildId,
        p_channel_id:
          message.channelId,
        p_normalized_content:
          normalizedContent,
      },
    );

  if (atomicError) {
    console.error(
      "Atomic Discord XP transaction error:",
      atomicError,
    );

    return;
  }

  if (
    !atomicResult ||
    atomicResult.success !== true
  ) {
    if (
      atomicResult &&
      atomicResult.duplicate
    ) {
      console.log(
        `[XP] Message ${message.id} was already processed by the atomic transaction.`,
      );
    } else {
      console.error(
        "[XP] Atomic XP transaction did not complete:",
        atomicResult,
      );
    }

    return;
  }

    // Record campaign activity only after XP is successfully awarded.
  try {
    await recordCampaignActiveDay(
      message,
      linkRecord.wallet_address,
    );
  } catch (campaignError) {
    // Campaign tracking failure must not interrupt the existing XP system.
    console.error(
      "[CAMPAIGN] Active-day recording failed:",
      campaignError,
    );
  }
  
  const newXP =
    Number(
      atomicResult.new_xp,
    ) || 0;

  const newLevel =
    Number(
      atomicResult.new_level,
    ) ||
    getLevelFromXP(newXP);

  /*
  |--------------------------------------------------------------------------
  | POST-XP SYSTEMS
  |--------------------------------------------------------------------------
  */

  const streak =
    await updateDailyStreak(
      message,
      linkRecord.wallet_address,
    );

  await checkDiscordAchievements(
    message,
    linkRecord.wallet_address,
    newXP,
    newLevel,
    streak,
  );

  await syncDiscordLevelRole(
    message,
    newLevel,
  );

  await checkDiscordQuests(
    message,
    linkRecord.wallet_address,
  );

  console.log(
    `[XP] +${XP_PER_MESSAGE} XP -> ${discordUsername} (${linkRecord.wallet_address}) | Total XP: ${newXP} | Level: ${newLevel}`,
  );
}

/*
|--------------------------------------------------------------------------
| BOT READY
|--------------------------------------------------------------------------
*/

client.once(
  Events.ClientReady,
  (readyClient) => {
    console.log(
      "=================================",
    );

    console.log(
      "Hedera Quest Discord Bot is ONLINE",
    );

    console.log(
      `Logged in as: ${readyClient.user.tag}`,
    );

    console.log(
      `Bot ID: ${readyClient.user.id}`,
    );

    console.log(
      "=================================",
    );
  },
);

/*
|--------------------------------------------------------------------------
| SLASH COMMAND HANDLER
|--------------------------------------------------------------------------
*/

client.on(
  Events.InteractionCreate,
  async (interaction) => {
    console.log(
      "[INTERACTION RECEIVED]",
      interaction.commandName,
    );
    try {
      if (!interaction.isChatInputCommand()) {
        return;
      }

      if (interaction.commandName === "verify") {
        console.log("[SLASH COMMAND] /verify triggered");

        await startDiscordVerification(interaction);
      }
    } catch (error) {
      console.error(
        "Slash command error:",
        error,
      );

      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({
          content: "Something went wrong. Please try again.",
          ephemeral: true,
        });
      }
    }
  },
);

/*
|--------------------------------------------------------------------------
| MESSAGE HANDLER
|--------------------------------------------------------------------------
*/

client.on(
  Events.MessageCreate,
  async (message) => {
    try {
      if (message.author.bot) {
        return;
      }

      console.log(
        `[MESSAGE] ${message.author.tag}: ${message.content}`,
      );

      if (
  message.content.trim() === "/verify"
) {
  console.log(
    "[VERIFY DEBUG] /verify received as a normal message, not a slash interaction.",
  );
  return;
}

      const content =
        message.content.trim();

      if (
        content.toLowerCase() ===
        "!ping"
      ) {
        await message.reply(
          "Pong! 🐧",
        );

        return;
      }


      if (
        content.toLowerCase() ===
        "!xp"
      ) {
        await showXP(message);

        return;
      }

      if (
        content.toLowerCase() ===
        "!rank"
      ) {
        await showRank(message);

        return;
      }

      if (
        content.toLowerCase() ===
        "!streak"
      ) {
        await showStreak(message);

        return;
      }

      if (
        content.toLowerCase() ===
        "!achievements"
      ) {
        await showAchievements(
          message,
        );

        return;
      }

      if (
        content.toLowerCase() ===
        "!quests"
      ) {
        await showQuests(message);

        return;
      }

      if (
        message.content.trim().toLowerCase() === "!campaign" ||
        message.content.trim().toLowerCase() === "!campaign stats"
      )

{
  const command = content
    .trim()
    .toLowerCase()
    .split(/\s+/);

  if (
    command[0] === "!campaign" &&
    command[1] === "stats"
  ) {
    await showPublicCampaignStats(message);
    return;
  }

  await showCampaignStatus(message);
  return;
}

      if (
        content
          .toLowerCase()
          .startsWith("!admin")
      ) {
        await handleAdminCommand(
          message,
          content,
        );

        return;
      }

      if (
        content
          .toLowerCase()
          .startsWith("!link")
      ) {
        const parts =
          content.split(/\s+/);

        if (parts.length < 2) {
          await message.reply(
            "Please provide your linking code. Example: `!link ABC123`",
          );

          return;
        }

        const code =
          parts[1];

        await linkDiscordWallet(
          message,
          code,
        );

        return;
      }

      if (
        content.startsWith("!")
      ) {
        return;
      }

      await awardDiscordXP(
        message,
      );
    } catch (error) {
      console.error(
        "Message handler error:",
        error,
      );
    }
  },
);

/*
|--------------------------------------------------------------------------
| SUPABASE CONNECTION TEST
|--------------------------------------------------------------------------
*/

async function testSupabaseConnection() {
  try {
    const {
      error,
    } =
      await supabase
        .from("users")
        .select("id")
        .limit(1);

    if (error) {
      console.error(
        "Supabase connection error:",
        error,
      );

      return;
    }

    console.log(
      "Supabase connection: OK",
    );
  } catch (error) {
    console.error(
      "Supabase test failed:",
      error,
    );
  }
}

/*
|--------------------------------------------------------------------------
| START BOT
|--------------------------------------------------------------------------
*/

async function startBot() {
  console.log(
    "Starting Hedera Quest Discord Bot...",
  );

  await testSupabaseConnection();

const verifyCommand = new SlashCommandBuilder()
  .setName("verify")
  .setDescription("Verify your Hedera wallet");

const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);

await rest.put(
  Routes.applicationCommands(process.env.CLIENT_ID),
  {
    body: [verifyCommand.toJSON()],
  },
);

console.log("Slash command /verify registered!");

  await client.login(
    DISCORD_TOKEN,
  );
}

startBot().catch(
  (error) => {
    console.error(
      "Failed to start Discord bot:",
      error,
    );

    process.exit(1);
  },
);