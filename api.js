const TelegramBot = require('node-telegram-bot-api');

// 🛡️ GLOBAL ERROR HANDLER
process.on('unhandledRejection', (error) => {
  console.error('🔴 Unhandled Promise Rejection:', error);
});

process.on('uncaughtException', (error) => {
  console.error('🔴 Uncaught Exception:', error);
});

// Get environment variables
const BOT_TOKEN = process.env.BOT_TOKEN;
const CHANNEL_ID = process.env.CHANNEL_ID;
const ADMIN_IDS = process.env.ADMIN_IDS ? process.env.ADMIN_IDS.split(',').map(Number) : [];
const BOT_USERNAME = process.env.BOT_USERNAME;

if (!BOT_TOKEN) {
  console.error('❌ BOT_TOKEN environment variable is required');
}

if (!CHANNEL_ID) {
  console.error('❌ CHANNEL_ID environment variable is required');
}

if (!BOT_USERNAME) {
  console.error('❌ BOT_USERNAME environment variable is required');
}

// Create bot instance (without polling)
const bot = new TelegramBot(BOT_TOKEN);

// ========== DATABASE (In-Memory) ========== //
const users = new Map();
const confessions = new Map();
const userStates = new Map();
const userCooldowns = new Map();
const userRateLimits = new Map();
const comments = new Map();
const privateChats = new Map();
const messageHistory = new Map();

let confessionNumberCounter = 1;
let maintenanceMode = false;

// ========== UTILITY FUNCTIONS ========== //
function sanitizeInput(text) {
  if (!text) return '';
  
  let sanitized = text
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+="[^"]*"/gi, '')
    .replace(/<[^>]*>/g, '')
    .trim();
  
  return sanitized;
}

function extractHashtags(text) {
  const hashtagRegex = /#[a-zA-Z0-9_]+/g;
  return text.match(hashtagRegex) || [];
}

function isAdmin(userId) {
  return ADMIN_IDS.includes(userId);
}

function checkCooldown(userId, action = 'confession', cooldownMs = 60000) {
  const now = Date.now();
  const userCooldown = userCooldowns.get(userId) || {};
  const lastAction = userCooldown[action];
  
  if (!lastAction) return true;
  return (now - lastAction) > cooldownMs;
}

function setCooldown(userId, action = 'confession') {
  const now = Date.now();
  const userCooldown = userCooldowns.get(userId) || {};
  userCooldown[action] = now;
  userCooldowns.set(userId, userCooldown);
}

function checkCommentRateLimit(userId, windowMs = 30000, maxComments = 3) {
  const now = Date.now();
  const userLimits = userRateLimits.get(userId) || [];
  const recent = userLimits.filter(ts => (now - ts) <= windowMs);
  return recent.length < maxComments;
}

function recordComment(userId) {
  const now = Date.now();
  const userLimits = userRateLimits.get(userId) || [];
  userLimits.push(now);
  const windowStart = now - 30000; // 30 seconds
  const filtered = userLimits.filter(ts => ts > windowStart);
  userRateLimits.set(userId, filtered);
}

function getUserLevel(commentCount) {
  if (commentCount >= 1000) return { level: 7, symbol: '👑', name: 'Level 7' };
  if (commentCount >= 500) return { level: 6, symbol: '🏅', name: 'Level 6' };
  if (commentCount >= 200) return { level: 5, symbol: '🥇', name: 'Level 5' };
  if (commentCount >= 100) return { level: 4, symbol: '🥈', name: 'Level 4' };
  if (commentCount >= 50) return { level: 3, symbol: '🥉', name: 'Level 3' };
  if (commentCount >= 25) return { level: 2, symbol: '🥈', name: 'Level 2' };
  return { level: 1, symbol: '🥉', name: 'Level 1' };
}

function getCommentCount(userId) {
  let count = 0;
  for (const commentData of comments.values()) {
    if (commentData.comments) {
      for (const comment of commentData.comments) {
        if (comment.userId === userId) {
          count++;
        }
      }
    }
  }
  return count;
}

// ========== MAIN MENU ========== //
const showMainMenu = async (chatId) => {
  const options = {
    reply_markup: {
      keyboard: [
        [{ text: '📝 Send Confession' }, { text: '👤 My Profile' }],
        [{ text: '🔥 Trending' }, { text: '🎯 Daily Check-in' }],
        [{ text: '🏷️ Hashtags' }, { text: '🏆 Best Commenters' }],
        [{ text: '⚙️ Settings' }, { text: 'ℹ️ About Us' }],
        [{ text: '🔍 Browse Users' }, { text: '📌 Rules' }]
      ],
      resize_keyboard: true
    }
  };

  const user = users.get(chatId) || {};
  const reputation = user.reputation || 0;
  const streak = user.dailyStreak || 0;
  const commentCount = getCommentCount(chatId);
  const levelInfo = getUserLevel(commentCount);

  await bot.sendMessage(chatId,
    `🤫 *JU Confession Bot*\n\n` +
    `👤 Profile: ${user.username || 'Not set'}\n` +
    `⭐ Reputation: ${reputation}\n` +
    `🔥 Streak: ${streak} days\n` +
    `🏆 Level: ${levelInfo.symbol} ${levelInfo.name} (${commentCount} comments)\n\n` +
    `Choose an option below:`,
    { parse_mode: 'Markdown', ...options }
  );
};

// ========== START COMMAND ========== //
const handleStart = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const args = msg.text.split(' ')[1];

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, 
      `⚠️ Maintenance Mode Active\n\nThe bot is currently under maintenance. Please try again later.`
    );
    return;
  }

  // Handle comment redirection
  if (args && args.startsWith('comments_')) {
    const confessionId = args.replace('comments_', '');
    await handleViewComments(chatId, confessionId);
    return;
  }

  // Register user if not exists
  if (!users.has(userId)) {
    users.set(userId, {
      telegramId: userId,
      username: msg.from.username || null,
      firstName: msg.from.first_name,
      joinedAt: new Date(),
      reputation: 0,
      dailyStreak: 0,
      lastCheckin: null,
      totalConfessions: 0,
      followers: [],
      following: [],
      achievements: [],
      bio: null,
      isActive: true,
      notifications: {
        newFollower: true,
        newComment: true,
        newConfession: true,
        directMessage: true
      },
      commentSettings: {
        allowComments: 'everyone',
        allowAnonymous: true,
        requireApproval: false
      }
    });
  }

  await bot.sendMessage(chatId,
    `🤫 *Welcome to JU Confession Bot!*\n\n` +
    `Send me your confession and it will be submitted anonymously for admin approval.\n\n` +
    `Your identity will never be revealed!`,
    { parse_mode: 'Markdown' }
  );

  await showMainMenu(chatId);
};

// ========== DAILY CHECKIN ========== //
const handleCheckin = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const user = users.get(userId);

  if (!user) {
    await bot.sendMessage(chatId, '❌ Please start the bot first with /start');
    return;
  }

  if (!user.isActive) {
    await bot.sendMessage(chatId, '❌ Your account has been blocked by admin.');
    return;
  }

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  const today = new Date().toDateString();
  const lastCheckin = user.lastCheckin ? new Date(user.lastCheckin).toDateString() : null;

  if (lastCheckin === today) {
    await bot.sendMessage(chatId, 
      `✅ You already checked in today!\n\nCurrent streak: ${user.dailyStreak} days`
    );
    return;
  }

  let newStreak = 1;
  if (lastCheckin) {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    
    if (lastCheckin === yesterday.toDateString()) {
      newStreak = user.dailyStreak + 1;
    }
  }

  user.dailyStreak = newStreak;
  user.lastCheckin = new Date().toISOString();
  user.reputation = (user.reputation || 0) + 2;
  users.set(userId, user);

  await bot.sendMessage(chatId, 
    `🎉 Daily Check-in!\n\n✅ +2 reputation points\nCurrent streak: ${newStreak} days`
  );
};

// ========== SEND CONFESSION ========== //
const handleSendConfession = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const user = users.get(userId);

  if (!user) {
    await bot.sendMessage(chatId, '❌ Please start the bot first with /start');
    return;
  }

  if (!user.isActive) {
    await bot.sendMessage(chatId, '❌ Your account has been blocked by admin.');
    return;
  }

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  // Check cooldown
  if (!checkCooldown(userId, 'confession', 60000)) {
    const userCooldown = userCooldowns.get(userId) || {};
    const lastSubmit = userCooldown.confession || 0;
    const waitTime = Math.ceil((60000 - (Date.now() - lastSubmit)) / 1000);
    await bot.sendMessage(chatId, `Please wait ${waitTime} seconds before submitting another confession.`);
    return;
  }

  userStates.set(userId, {
    state: 'awaiting_confession',
    confessionData: {}
  });

  await bot.sendMessage(chatId,
    `✍️ *Send Your Confession*\n\nType your confession below (max 1000 characters):\n\nYou can add hashtags like #love #study #funny`,
    { parse_mode: 'Markdown' }
  );
};

// ========== VIEW PROFILE ========== //
const handleMyProfile = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const user = users.get(userId);

  if (!user) {
    await bot.sendMessage(chatId, '❌ Please start the bot first with /start');
    return;
  }

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  const commentCount = getCommentCount(userId);
  const levelInfo = getUserLevel(commentCount);

  const profileText = `👤 *My Profile*\n\n`;
  const username = user.username ? `**Username:** $${user.username}\n` : `**Username:** Not set\n`;
  const level = `**Level:** ${levelInfo.symbol} ${levelInfo.name} (${commentCount} comments)\n`;
  const bio = user.bio ? `**Bio:** ${user.bio}\n` : `**Bio:** Not set\n`;
  const followers = `**Followers:** ${user.followers?.length || 0}\n`;
  const following = `**Following:** ${user.following?.length || 0}\n`;
  const confessions = `**Total Confessions:** ${user.totalConfessions || 0}\n`;
  const reputation = `**Reputation:** ${user.reputation || 0}\n`;
  const achievements = `**Achievements:** ${user.achievements?.length || 0}\n`;
  const streak = `**Daily Streak:** ${user.dailyStreak || 0} days\n`;
  const joinDate = `**Member Since:** ${new Date(user.joinedAt).toLocaleDateString()}\n`;

  const fullText = profileText + username + level + bio + followers + following + confessions + reputation + achievements + streak + joinDate;

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Set Username', callback_data: 'set_username' },
          { text: '📝 Set Bio', callback_data: 'set_bio' }
        ],
        [
          { text: '🔒 Comment Settings', callback_data: 'comment_settings' },
          { text: '📝 My Confessions', callback_data: 'my_confessions' }
        ],
        [
          { text: '👥 Followers', callback_data: 'show_followers' },
          { text: '👥 Following', callback_data: 'show_following' }
        ],
        [
          { text: '🏆 View Achievements', callback_data: 'view_achievements' },
          { text: '🏆 View Rankings', callback_data: 'view_rankings' }
        ],
        [
          { text: '🔍 Browse Users', callback_data: 'browse_users' },
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, fullText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== MY CONFESSIONS ========== //
const handleMyConfessions = async (chatId, userId) => {
  const user = users.get(userId);
  if (!user) {
    await bot.sendMessage(chatId, '❌ Please start the bot first with /start');
    return;
  }

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  // Find user's confessions
  const userConfessions = Array.from(confessions.values())
    .filter(conf => conf.userId === userId)
    .sort((a, b) => b.confessionNumber - a.confessionNumber);

  if (userConfessions.length === 0) {
    await bot.sendMessage(chatId, 
      `📝 *My Confessions*\n\nYou haven't submitted any confessions yet.`
    );
    return;
  }

  let confessionsText = `📝 *My Confessions*\n\n`;

  for (const conf of userConfessions.slice(0, 10)) { // Show first 10
    const status = conf.status.charAt(0).toUpperCase() + conf.status.slice(1);
    const comments = conf.totalComments || 0;
    const likes = conf.likes || 0;
    
    confessionsText += `#${conf.confessionNumber} - ${status}\n`;
    confessionsText += `"${conf.text.substring(0, 50)}${conf.text.length > 50 ? '...' : ''}"\n`;
    confessionsText += `Comments: ${comments} | Likes: ${likes}\n\n`;
  }

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Send New', callback_data: 'send_confession' },
          { text: '🔄 Refresh', callback_data: 'my_confessions' }
        ],
        [
          { text: '🔙 Back to Profile', callback_data: 'my_profile' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, confessionsText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== TRENDING CONFESSIONS ========== //
const handleTrending = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  const approvedConfessions = Array.from(confessions.values())
    .filter(conf => conf.status === 'approved')
    .sort((a, b) => (b.totalComments || 0) - (a.totalComments || 0))
    .slice(0, 5);

  if (approvedConfessions.length === 0) {
    await bot.sendMessage(chatId, 
      `🔥 *Trending Confessions*\n\nNo trending confessions yet. Be the first to submit one!`
    );
    return;
  }

  let trendingText = `🔥 *Trending Confessions*\n\n`;

  approvedConfessions.forEach((confession, index) => {
    trendingText += `${index + 1}. #${confession.confessionNumber}\n`;
    trendingText += `   ${confession.text.substring(0, 100)}${confession.text.length > 100 ? '...' : ''}\n`;
    trendingText += `   Comments: ${confession.totalComments || 0}\n\n`;
  });

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Send Confession', callback_data: 'send_confession' },
          { text: '🔍 Browse Users', callback_data: 'browse_users' }
        ],
        [
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, trendingText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== HASHTAGS ========== //
const handleHashtags = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  const hashtagCount = {};
  for (const conf of confessions.values()) {
    if (conf.status === 'approved' && conf.hashtags) {
      conf.hashtags.forEach(tag => {
        hashtagCount[tag] = (hashtagCount[tag] || 0) + 1;
      });
    }
  }

  const sortedHashtags = Object.entries(hashtagCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  if (sortedHashtags.length === 0) {
    await bot.sendMessage(chatId, 
      `🏷️ *Popular Hashtags*\n\nNo hashtags found yet. Use #hashtags in your confessions!`
    );
    return;
  }

  let hashtagsText = `🏷️ *Popular Hashtags*\n\n`;

  sortedHashtags.forEach(([tag, count], index) => {
    hashtagsText += `${index + 1}. ${tag} (${count} uses)\n`;
  });

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Send Confession', callback_data: 'send_confession' },
          { text: '🔍 Browse Users', callback_data: 'browse_users' }
        ],
        [
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, hashtagsText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== BEST COMMENTERS ========== //
const handleBestCommenters = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  // Count comments per user
  const commentCounts = {};
  for (const commentData of comments.values()) {
    if (commentData.comments) {
      for (const comment of commentData.comments) {
        const userId = comment.userId;
        commentCounts[userId] = (commentCounts[userId] || 0) + 1;
      }
    }
  }

  // Sort users by comment count
  const sortedUsers = Object.entries(commentCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  if (sortedUsers.length === 0) {
    await bot.sendMessage(chatId, 
      `🏆 *Best Commenters*\n\nNo comments yet. Be the first to comment!`
    );
    return;
  }

  let commentersText = `🏆 *Best Commenters - Weekly*\n\n`;

  for (let i = 0; i < sortedUsers.length; i++) {
    const [userId, count] = sortedUsers[i];
    const user = users.get(parseInt(userId));
    const userLevel = getUserLevel(count);
    
    commentersText += `${i + 1}. ${userLevel.symbol} $${user?.username || 'Anonymous'} (${count} comments)\n`;
  }

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🔄 Weekly', callback_data: 'best_commenters_weekly' },
          { text: '📅 Monthly', callback_data: 'best_commenters_monthly' }
        ],
        [
          { text: '📈 All Time', callback_data: 'best_commenters_all' },
          { text: '🔍 View My Rank', callback_data: 'view_my_rank' }
        ],
        [
          { text: '📝 Add Comment', callback_data: 'add_comment' },
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, commentersText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== BROWSE USERS ========== //
const handleBrowseUsers = async (msg) => {
  const chatId = msg.chat.id;
  const currentUserId = msg.from.id;
  const userId = msg.from.id;

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  const allUsers = Array.from(users.values())
    .filter(user => user.username && user.isActive !== false && user.telegramId !== currentUserId)
    .sort((a, b) => (b.reputation || 0) - (a.reputation || 0))
    .slice(0, 10);

  if (allUsers.length === 0) {
    await bot.sendMessage(chatId, 
      `🔍 *Browse Users*\n\nNo users found.`
    );
    return;
  }

  let usersText = `🔍 *Browse Users*\n\n`;
  const keyboard = [];

  for (const user of allUsers) {
    const name = user.username;
    const bio = user.bio || 'No bio';
    const followers = user.followers?.length || 0;
    const reputation = user.reputation || 0;
    const commentCount = getCommentCount(user.telegramId);
    const levelInfo = getUserLevel(commentCount);

    usersText += `• ${levelInfo.symbol} $${name} (${reputation}⭐, ${followers} followers)\n`;
    usersText += `  ${bio}\n\n`;

    keyboard.push([
      { text: `👤 View $${name}`, callback_data: `view_profile_${user.telegramId}` }
    ]);
  }

  keyboard.push([{ text: '🔙 Back to Menu', callback_data: 'back_to_menu' }]);

  const inlineKeyboard = {
    reply_markup: {
      inline_keyboard: keyboard
    }
  };

  await bot.sendMessage(chatId, usersText, { 
    parse_mode: 'Markdown',
    ...inlineKeyboard
  });
};

// ========== ABOUT US ========== //
const handleAbout = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  const text = `ℹ️ *About Us*\n\nThis is an anonymous confession platform for JU students.\n\nFeatures:\n• Anonymous confessions\n• Admin approval system\n• User profiles\n• Social features\n• Comment system\n• Reputation system\n• Achievements\n• Daily check-ins\n• Level system\n• Best commenters\n\n100% private and secure.`;

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Send Confession', callback_data: 'send_confession' },
          { text: '🎯 Daily Check-in', callback_data: 'daily_checkin' }
        ],
        [
          { text: '🔍 Browse Users', callback_data: 'browse_users' },
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, text, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== RULES ========== //
const handleRules = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active');
    return;
  }

  const text = `📌 *Confession Rules*\n\n✅ Be respectful\n✅ No personal attacks\n✅ No spam or ads\n✅ Keep it anonymous\n✅ No hate speech\n✅ No illegal content\n✅ No harassment\n✅ Use appropriate hashtags`;

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Send Confession', callback_data: 'send_confession' },
          { text: '🎯 Daily Check-in', callback_data: 'daily_checkin' }
        ],
        [
          { text: '🔍 Browse Users', callback_data: 'browse_users' },
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, text, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== HANDLE CONFESSIOIN SUBMISSION ========== //
const handleConfessionSubmission = async (msg, text) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!text || text.trim().length < 5) {
    await bot.sendMessage(chatId, '❌ Confession too short. Minimum 5 characters.');
    return;
  }

  if (text.length > 1000) {
    await bot.sendMessage(chatId, '❌ Confession too long. Maximum 1000 characters.');
    return;
  }

  try {
    const sanitizedText = sanitizeInput(text);
    const confessionId = `confess_${userId}_${Date.now()}`;
    const hashtags = extractHashtags(sanitizedText);

    const confessionNumber = confessionNumberCounter++;
    const confessionData = {
      id: confessionId,
      confessionId: confessionId,
      userId: userId,
      text: sanitizedText.trim(),
      status: 'pending',
      createdAt: new Date().toISOString(),
      hashtags: hashtags,
      totalComments: 0,
      confessionNumber: confessionNumber,
      likes: 0
    };

    confessions.set(confessionId, confessionData);

    // Update user stats
    const user = users.get(userId);
    if (user) {
      user.totalConfessions = (user.totalConfessions || 0) + 1;
      users.set(userId, user);
    }

    // Set cooldown
    setCooldown(userId, 'confession');

    // Notify admins
    await notifyAdmins(confessionId, sanitizedText);

    const keyboard = {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '📝 Send Another', callback_data: 'send_confession' },
            { text: '🎯 Daily Check-in', callback_data: 'daily_checkin' }
          ],
          [
            { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
          ]
        ]
      }
    };

    await bot.sendMessage(chatId,
      `✅ *Confession Submitted!*\n\nYour confession is under review. You'll be notified when approved.`,
      { parse_mode: 'Markdown', ...keyboard }
    );

  } catch (error) {
    console.error('Submission error:', error);
    await bot.sendMessage(chatId, '❌ Error submitting confession. Please try again.');
  }
};

// ========== NOTIFY ADMINS ========== //
const notifyAdmins = async (confessionId, text) => {
  const message = `🤫 *New Confession*\n\n${text}\n\n*Actions:*`;

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ Approve', callback_data: `approve_${confessionId}` },
          { text: '❌ Reject', callback_data: `reject_${confessionId}` }
        ]
      ]
    }
  };

  for (const adminId of ADMIN_IDS) {
    try {
      await bot.sendMessage(adminId, message, { 
        parse_mode: 'Markdown', 
        ...keyboard 
      });
    } catch (error) {
      console.error(`Admin notify error ${adminId}:`, error);
    }
  }
};

// ========== POST TO CHANNEL ========== //
const postToChannel = async (text, number, confessionId) => {
  const message = `#${number}\n\n${text}`;

  try {
    await bot.sendMessage(CHANNEL_ID, message);
    
    const commentMessage = `#${number}\n\n${text}\n\n[ 👁️‍🗨️ View/Add Comments (0) ] [ 👤 Follow Author ]`;
    
    await bot.sendMessage(CHANNEL_ID, commentMessage, {
      reply_markup: {
        inline_keyboard: [
          [
            { 
              text: '👁️‍🗨️ View/Add Comments', 
              url: `https://t.me/${BOT_USERNAME}?start=comments_${confessionId}`
            },
            { 
              text: '👤 Follow Author', 
              url: `https://t.me/${BOT_USERNAME}?start=profile_${confessionId}`
            }
          ]
        ]
      }
    });

    comments.set(confessionId, {
      confessionId: confessionId,
      confessionNumber: number,
      confessionText: text,
      comments: [],
      totalComments: 0
    });
    
  } catch (error) {
    console.error('Channel post error:', error);
  }
};

// ========== NOTIFY USER ========== //
const notifyUser = async (userId, number, status, reason = '') => {
  try {
    let message = '';
    if (status === 'approved') {
      message = `🎉 *Your Confession #${number} was approved!*\n\nIt has been posted to the channel.\n\n⭐ +10 reputation points`;
    } else if (status === 'rejected') {
      message = `❌ *Confession Not Approved*\n\nReason: ${reason}\n\nYou can submit a new one.`;
    } else {
      message = `❌ *Confession Not Approved*\n\nReason: ${reason}\n\nYou can submit a new one.`;
    }

    await bot.sendMessage(userId, message, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('User notify error:', error);
  }
};

// ========== VIEW COMMENTS ========== //
const handleViewComments = async (chatId, confessionId, page = 1) => {
  const commentData = comments.get(confessionId);
  
  if (!commentData) {
    await bot.sendMessage(chatId, '❌ Confession not found.');
    return;
  }

  const commentList = commentData.comments || [];
  const commentsPerPage = 3;
  const totalPages = Math.ceil(commentList.length / commentsPerPage);
  const startIndex = (page - 1) * commentsPerPage;
  const endIndex = startIndex + commentsPerPage;
  const pageComments = commentList.slice(startIndex, endIndex);

  let commentText = `💬 Comments for Confession #${commentData.confessionNumber}\n`;
  commentText += `This is the confession text...\n\n`;

  if (pageComments.length === 0) {
    commentText += 'No comments yet. Be the first to comment!\n\n';
  } else {
    commentText += `Comments (${startIndex + 1}-${Math.min(endIndex, commentList.length)} of ${commentList.length}):\n\n`;
    for (let i = 0; i < pageComments.length; i++) {
      const comment = pageComments[i];
      const user = users.get(comment.userId);
      const userLevel = getUserLevel(getCommentCount(comment.userId));
      
      commentText += `${startIndex + i + 1}. ${comment.text}\n`;
      commentText += `   - ${userLevel.symbol} $${user?.username || 'Anonymous'}\n\n`;
    }
  }

  const confession = confessions.get(confessionId);
  const author = users.get(confession?.userId);

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Add Comment', callback_data: `add_comment_${confessionId}` },
          { text: author ? `👤 Follow $${author.username}` : '👤 Follow Author', callback_data: `follow_author_${confessionId}` }
        ]
      ]
    }
  };

  // Add pagination buttons if needed
  if (totalPages > 1) {
    const paginationRow = [];
    
    if (page > 1) {
      paginationRow.push({ text: '⬅️ Previous', callback_data: `comments_page_${confessionId}_${page - 1}` });
    }
    
    paginationRow.push({ text: `${page}/${totalPages}`, callback_data: `comments_page_${confessionId}_${page}` });
    
    if (page < totalPages) {
      paginationRow.push({ text: 'Next ➡️', callback_data: `comments_page_${confessionId}_${page + 1}` });
    }
    
    keyboard.reply_markup.inline_keyboard.push(paginationRow);
  }

  keyboard.reply_markup.inline_keyboard.push([
    { text: '👤 View Profile', callback_data: 'view_profile' },
    { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
  ]);

  await bot.sendMessage(chatId, commentText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== ADD COMMENT ========== //
const handleAddComment = async (chatId, confessionId, commentText) => {
  const userId = chatId;
  
  if (!commentText || commentText.trim().length < 3) {
    await bot.sendMessage(chatId, '❌ Comment too short. Minimum 3 characters.');
    return;
  }

  if (!checkCommentRateLimit(userId)) {
    await bot.sendMessage(chatId, '❌ Too many comments. Please wait before adding another comment.');
    return;
  }

  const commentData = comments.get(confessionId);
  if (!commentData) {
    await bot.sendMessage(chatId, '❌ Confession not found.');
    return;
  }

  const sanitizedComment = sanitizeInput(commentText);

  const newComment = {
    id: `comment_${Date.now()}_${userId}`,
    text: sanitizedComment.trim(),
    userId: userId,
    userName: users.get(userId)?.firstName || 'Anonymous',
    timestamp: new Date().toLocaleString(),
    createdAt: new Date().toISOString()
  };

  if (!commentData.comments) {
    commentData.comments = [];
  }
  commentData.comments.push(newComment);
  commentData.totalComments = (commentData.totalComments || 0) + 1;
  comments.set(confessionId, commentData);

  const confession = confessions.get(confessionId);
  if (confession) {
    confession.totalComments = commentData.totalComments;
    confessions.set(confessionId, confession);
  }

  recordComment(userId);

  const user = users.get(userId);
  if (user) {
    user.reputation = (user.reputation || 0) + 5;
    users.set(userId, user);
  }

  await bot.sendMessage(chatId, '✅ Comment added successfully!');
  
  await handleViewComments(chatId, confessionId);
};

// ========== ADMIN COMMANDS ========== //
const handleAdmin = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;

  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied. Admin only command.');
    return;
  }

  const totalUsers = users.size;
  const totalConfessions = confessions.size;
  const pendingConfessions = Array.from(confessions.values()).filter(c => c.status === 'pending').length;
  const approvedConfessions = Array.from(confessions.values()).filter(c => c.status === 'approved').length;
  const rejectedConfessions = Array.from(confessions.values()).filter(c => c.status === 'rejected').length;

  const text = `🔐 *Admin Dashboard*\n\n`;
  const usersStat = `**Total Users:** ${totalUsers}\n`;
  const confessionsStat = `**Pending Confessions:** ${pendingConfessions}\n`;
  const approvedStat = `**Approved Confessions:** ${approvedConfessions}\n`;
  const rejectedStat = `**Rejected Confessions:** ${rejectedConfessions}\n`;

  const fullText = text + usersStat + confessionsStat + approvedStat + rejectedStat;

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '👥 Manage Users', callback_data: 'manage_users' },
          { text: '📝 Review Confessions', callback_data: 'review_confessions' }
        ],
        [
          { text: '📊 Bot Statistics', callback_data: 'bot_stats' },
          { text: '❌ Block User', callback_data: 'block_user' }
        ],
        [
          { text: '💬 Monitor Chats', callback_data: 'monitor_chats' },
          { text: '👤 Add Admin', callback_data: 'add_admin' }
        ],
        [
          { text: '🔧 Maintenance Mode', callback_data: maintenanceMode ? 'disable_maintenance' : 'enable_maintenance' },
          { text: '✉️ Message User', callback_data: 'message_user' }
        ],
        [
          { text: '📢 Broadcast Message', callback_data: 'broadcast_message' },
          { text: '⚙️ Bot Settings', callback_data: 'bot_settings' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, fullText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== CALLBACK QUERY HANDLER ========== //
const handleCallbackQuery = async (callbackQuery) => {
  const message = callbackQuery.message;
  const userId = callbackQuery.from.id;
  const data = callbackQuery.data;
  const chatId = message.chat.id;

  if (maintenanceMode && !isAdmin(userId) && !data.startsWith('admin_')) {
    await bot.answerCallbackQuery(callbackQuery.id, { text: '⚠️ Maintenance Mode Active' });
    return;
  }

  try {
    if (data.startsWith('approve_')) {
      const confessionId = data.replace('approve_', '');
      await handleApproveConfession(chatId, userId, confessionId, callbackQuery.id);
    } else if (data.startsWith('reject_')) {
      const confessionId = data.replace('reject_', '');
      await handleRejectConfession(chatId, userId, confessionId, callbackQuery.id);
    } else if (data.startsWith('add_comment_')) {
      const confessionId = data.replace('add_comment_', '');
      await handleStartComment(chatId, confessionId, callbackQuery.id);
    } else if (data.startsWith('comments_page_')) {
      const parts = data.split('_');
      const confessionId = parts[2];
      const page = parseInt(parts[3]);
      await handleViewComments(chatId, confessionId, page);
    } else if (data.startsWith('view_profile_')) {
      const targetUserId = parseInt(data.replace('view_profile_', ''));
      await handleViewProfile(chatId, targetUserId, callbackQuery.id);
    } else if (data.startsWith('follow_')) {
      const targetUserId = parseInt(data.replace('follow_', ''));
      await handleFollowUser(chatId, userId, targetUserId);
    } else if (data.startsWith('unfollow_')) {
      const targetUserId = parseInt(data.replace('unfollow_', ''));
      await handleUnfollowUser(chatId, userId, targetUserId);
    } else if (data === 'send_confession') {
      await handleSendConfession({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'my_profile') {
      await handleMyProfile({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'daily_checkin') {
      await handleCheckin({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'back_to_menu') {
      await showMainMenu(chatId);
    } else if (data === 'manage_users') {
      await handleManageUsers(chatId, userId);
    } else if (data === 'review_confessions') {
      await handleReviewConfessions(chatId, userId);
    } else if (data === 'bot_stats') {
      await handleBotStats(chatId, userId);
    } else if (data === 'block_user') {
      await handleStartBlockUser(chatId, userId);
    } else if (data === 'admin_menu') {
      await handleAdmin({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'set_username') {
      await handleStartSetUsername(chatId, userId);
    } else if (data === 'set_bio') {
      await handleStartSetBio(chatId, userId);
    } else if (data === 'show_followers') {
      await handleShowFollowers({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'show_following') {
      await handleShowFollowing({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'view_achievements') {
      await handleAchievements({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'browse_users') {
      await handleBrowseUsers({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'my_confessions') {
      await handleMyConfessions(chatId, userId);
    } else if (data === 'comment_settings') {
      await handleCommentSettings(chatId, userId);
    } else if (data === 'view_rankings') {
      await handleBestCommenters({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'view_my_rank') {
      await handleViewMyRank(chatId, userId);
    } else if (data === 'monitor_chats') {
      await handleMonitorChats(chatId, userId);
    } else if (data === 'add_admin') {
      await handleAddAdmin(chatId, userId);
    } else if (data === 'enable_maintenance') {
      await handleEnableMaintenance(chatId, userId);
    } else if (data === 'disable_maintenance') {
      await handleDisableMaintenance(chatId, userId);
    } else if (data === 'message_user') {
      await handleMessageUser(chatId, userId);
    } else if (data === 'broadcast_message') {
      await handleBroadcastMessage(chatId, userId);
    } else if (data === 'bot_settings') {
      await handleBotSettings(chatId, userId);
    }

    await bot.answerCallbackQuery(callbackQuery.id);
  } catch (error) {
    console.error('Callback error:', error);
    await bot.answerCallbackQuery(callbackQuery.id, { text: '❌ Error processing request' });
  }
};

// ========== ADMIN CONFIRMATION HANDLERS ========== //
const handleApproveConfession = async (chatId, userId, confessionId, callbackQueryId) => {
  if (!isAdmin(userId)) {
    await bot.answerCallbackQuery(callbackQueryId, { text: '❌ Access denied' });
    return;
  }

  const confession = confessions.get(confessionId);
  if (!confession) {
    await bot.answerCallbackQuery(callbackQueryId, { text: '❌ Confession not found' });
    return;
  }

  confession.status = 'approved';
  confessions.set(confessionId, confession);

  const user = users.get(confession.userId);
  if (user) {
    user.reputation = (user.reputation || 0) + 10;
    users.set(confession.userId, user);
  }

  await postToChannel(confession.text, confession.confessionNumber, confessionId);
  await notifyUser(confession.userId, confession.confessionNumber, 'approved');

  try {
    await bot.editMessageText(
      `✅ *Confession #${confession.confessionNumber} Approved!*\n\nPosted to channel successfully.`,
      { 
        chat_id: chatId,
        message_id: message.message_id,
        parse_mode: 'Markdown'
      }
    );
  } catch (editError) {
    await bot.sendMessage(chatId, 
      `✅ *Confession #${confession.confessionNumber} Approved!*\n\nPosted to channel successfully.`
    );
  }
  
  await bot.answerCallbackQuery(callbackQueryId, { text: 'Approved!' });
};

const handleRejectConfession = async (chatId, userId, confessionId, callbackQueryId) => {
  if (!isAdmin(userId)) {
    await bot.answerCallbackQuery(callbackQueryId, { text: '❌ Access denied' });
    return;
  }

  userStates.set(userId, {
    state: 'awaiting_rejection_reason',
    confessionId: confessionId,
    originalCallbackQueryId: callbackQueryId
  });

  await bot.editMessageText(
    `❌ *Rejecting Confession*\n\nPlease provide rejection reason:`,
    { 
      chat_id: chatId,
      message_id: message.message_id,
      parse_mode: 'Markdown'
    }
  );
};

const handleStartComment = async (chatId, confessionId, callbackQueryId) => {
  userStates.set(chatId, {
    state: 'awaiting_comment',
    confessionId: confessionId
  });

  await bot.editMessageText(
    `📝 *Add Comment*\n\nType your comment for this confession:`,
    { 
      chat_id: chatId,
      message_id: message.message_id,
      parse_mode: 'Markdown'
    }
  );
};

const handleViewProfile = async (chatId, targetUserId, callbackQueryId) => {
  const targetUser = users.get(targetUserId);
  const currentUser = users.get(chatId);

  if (!targetUser) {
    await bot.answerCallbackQuery(callbackQueryId, { text: '❌ User not found' });
    return;
  }

  const commentCount = getCommentCount(targetUserId);
  const levelInfo = getUserLevel(commentCount);

  const profileText = `👤 *Profile*\n\n`;
  const username = targetUser.username ? `**Username:** $${targetUser.username}\n` : '';
  const level = `**Level:** ${levelInfo.symbol} ${levelInfo.name} (${commentCount} comments)\n`;
  const bio = targetUser.bio ? `**Bio:** ${targetUser.bio}\n` : `**Bio:** No bio\n`;
  const followers = `**Followers:** ${targetUser.followers?.length || 0}\n`;
  const following = `**Following:** ${targetUser.following?.length || 0}\n`;
  const confessions = `**Confessions:** ${targetUser.totalConfessions || 0}\n`;
  const reputation = `**Reputation:** ${targetUser.reputation || 0}⭐\n`;
  const achievements = `**Achievements:** ${targetUser.achievements?.length || 0}\n`;
  const joinDate = `**Member Since:** ${new Date(targetUser.joinedAt).toLocaleDateString()}\n`;

  const fullText = profileText + username + level + bio + followers + following + confessions + reputation + achievements + joinDate;

  const isFollowing = currentUser?.following?.includes(targetUserId);
  
  const keyboard = [
    [isFollowing 
      ? { text: '✅ Following', callback_data: `unfollow_${targetUserId}` }
      : { text: '➕ Follow', callback_data: `follow_${targetUserId}` }
    ]
  ];
  
  keyboard.push([{ text: '💬 Message', callback_data: `message_user_${targetUserId}` }]);
  keyboard.push([{ text: '🔙 Back to Menu', callback_data: 'back_to_menu' }]);

  try {
    await bot.editMessageText(fullText, { 
      chat_id: chatId,
      message_id: message.message_id,
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: keyboard }
    });
  } catch (error) {
    await bot.sendMessage(chatId, fullText, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: keyboard }
    });
  }
};

// ========== MANAGE USERS (ADMIN) ========== //
const handleManageUsers = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  const allUsersArray = Array.from(users.entries());
  const userText = `👥 *Manage Users*\n\nTotal Users: ${allUsersArray.length}\n\n`;
  
  const keyboard = [];
  
  for (const [id, userData] of allUsersArray.slice(0, 10)) {
    const username = userData.username || 'No username';
    keyboard.push([
      { text: `🔍 View $${username}`, callback_data: `view_user_${id}` }
    ]);
  }
  
  keyboard.push([{ text: '🔙 Admin Menu', callback_data: 'admin_menu' }]);

  await bot.sendMessage(chatId, userText, { 
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: keyboard }
  });
};

// ========== REVIEW CONFESSIONS (ADMIN) ========== //
const handleReviewConfessions = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  const pendingConfessions = Array.from(confessions.values())
    .filter(c => c.status === 'pending')
    .slice(0, 10);

  if (pendingConfessions.length === 0) {
    await bot.sendMessage(chatId, 
      `📝 *Pending Confessions*\n\nNo pending confessions to review.`
    );
    return;
  }

  let confessionsText = `📝 *Pending Confessions*\n\n`;

  for (const conf of pendingConfessions) {
    const user = users.get(conf.userId);
    const username = user?.username ? `$${user.username}` : `ID: ${conf.userId}`;
    
    confessionsText += `• From: ${username}\n`;
    confessionsText += `  Confession: "${conf.text.substring(0, 50)}${conf.text.length > 50 ? '...' : ''}"\n\n`;
  }

  const keyboard = [];

  for (const conf of pendingConfessions) {
    keyboard.push([
      { text: `✅ Approve #${conf.confessionNumber}`, callback_data: `approve_${conf.confessionId}` },
      { text: `❌ Reject #${conf.confessionNumber}`, callback_data: `reject_${conf.confessionId}` }
    ]);
  }

  keyboard.push([{ text: '🔙 Admin Menu', callback_data: 'admin_menu' }]);

  await bot.sendMessage(chatId, confessionsText, { 
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: keyboard }
  });
};

// ========== ADDITIONAL ADMIN HANDLERS ========== //
const handleBotStats = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  const totalUsers = users.size;
  const totalConfessions = confessions.size;
  const pendingConfessions = Array.from(confessions.values()).filter(c => c.status === 'pending').length;
  const approvedConfessions = Array.from(confessions.values()).filter(c => c.status === 'approved').length;
  const rejectedConfessions = Array.from(confessions.values()).filter(c => c.status === 'rejected').length;
  const totalComments = Array.from(comments.values()).reduce((sum, commentData) => sum + (commentData.comments?.length || 0), 0);

  const statsText = `📊 *Bot Statistics*\n\n`;
  const usersStat = `**Total Users:** ${totalUsers}\n`;
  const confessionsStat = `**Total Confessions:** ${totalConfessions}\n`;
  const pendingStat = `**Pending Confessions:** ${pendingConfessions}\n`;
  const approvedStat = `**Approved Confessions:** ${approvedConfessions}\n`;
  const rejectedStat = `**Rejected Confessions:** ${rejectedConfessions}\n`;
  const commentsStat = `**Total Comments:** ${totalComments}\n`;
  const maintenanceStat = `**Maintenance Mode:** ${maintenanceMode ? '✅ Enabled' : '❌ Disabled'}\n`;

  const fullText = statsText + usersStat + confessionsStat + pendingStat + approvedStat + rejectedStat + commentsStat + maintenanceStat;

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '👥 Manage Users', callback_data: 'manage_users' },
          { text: '📝 Review Confessions', callback_data: 'review_confessions' }
        ],
        [
          { text: '🔙 Admin Menu', callback_data: 'admin_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, fullText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

const handleStartBlockUser = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  await bot.sendMessage(chatId, 
    `❌ *Block User*\n\nEnter user ID to block:`
  );
};

// ========== PROFILE MANAGEMENT ========== //
const handleStartSetUsername = async (chatId, userId) => {
  userStates.set(userId, {
    state: 'awaiting_username',
    originalChatId: chatId
  });

  await bot.sendMessage(chatId, 
    `📝 *Set Username*\n\nEnter your desired username (without $ symbol):\n\nMust be 3-20 characters, letters/numbers/underscores only.`
  );
};

const handleStartSetBio = async (chatId, userId) => {
  userStates.set(userId, {
    state: 'awaiting_bio',
    originalChatId: chatId
  });

  await bot.sendMessage(chatId, 
    `📝 *Set Bio*\n\nEnter your bio (max 100 characters):`
  );
};

const handleShowFollowers = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const user = users.get(userId);

  if (!user) {
    await bot.sendMessage(chatId, '❌ Please start the bot first with /start');
    return;
  }

  const followers = user.followers || [];
  
  if (followers.length === 0) {
    await bot.sendMessage(chatId, 
      `👥 *Your Followers*\n\nNo followers yet.`
    );
    return;
  }

  let followersText = `👥 *Your Followers (${followers.length})*\n\n`;
  
  for (const followerId of followers) {
    const follower = users.get(followerId);
    const name = follower?.username ? `$${follower.username}` : 'Anonymous';
    const commentCount = getCommentCount(followerId);
    const levelInfo = getUserLevel(commentCount);
    followersText += `• ${levelInfo.symbol} ${name}\n`;
  }

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🔍 Browse Users', callback_data: 'browse_users' },
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, followersText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

const handleShowFollowing = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const user = users.get(userId);

  if (!user) {
    await bot.sendMessage(chatId, '❌ Please start the bot first with /start');
    return;
  }

  const following = user.following || [];
  
  if (following.length === 0) {
    await bot.sendMessage(chatId, 
      `👥 *You're Following*\n\nNot following anyone yet.`
    );
    return;
  }

  let followingText = `👥 *You're Following (${following.length})*\n\n`;
  
  for (const followingId of following) {
    const followee = users.get(followingId);
    const name = followee?.username ? `$${followee.username}` : 'Anonymous';
    const commentCount = getCommentCount(followingId);
    const levelInfo = getUserLevel(commentCount);
    followingText += `• ${levelInfo.symbol} ${name}\n`;
  }

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🔍 Browse Users', callback_data: 'browse_users' },
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, followingText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== USER MANAGEMENT ========== //
const handleViewUser = async (chatId, adminId, targetUserId) => {
  if (!isAdmin(adminId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  const user = users.get(targetUserId);
  if (!user) {
    await bot.sendMessage(chatId, '❌ User not found');
    return;
  }

  const commentCount = getCommentCount(targetUserId);
  const levelInfo = getUserLevel(commentCount);

  const text = `👤 *User Details*\n\n`;
  const id = `**User ID:** ${user.telegramId}\n`;
  const username = user.username ? `**Username:** $${user.username}\n` : '';
  const level = `**Level:** ${levelInfo.symbol} ${levelInfo.name} (${commentCount} comments)\n`;
  const bio = user.bio ? `**Bio:** ${user.bio}\n` : '';
  const followers = `**Followers:** ${user.followers?.length || 0}\n`;
  const following = `**Following:** ${user.following?.length || 0}\n`;
  const confessions = `**Confessions:** ${user.totalConfessions || 0}\n`;
  const reputation = `**Reputation:** ${user.reputation || 0}\n`;
  const achievements = `**Achievements:** ${user.achievements?.length || 0}\n`;
  const status = `**Status:** ${user.isActive ? '✅ Active' : '❌ Blocked'}\n`;
  const joinDate = `**Join Date:** ${new Date(user.joinedAt).toLocaleDateString()}\n`;

  const fullText = text + id + username + level + bio + followers + following + confessions + reputation + achievements + status + joinDate;

  const keyboard = {
    inline_keyboard: [
      [
        { text: '✉️ Message User', callback_data: `message_user_${targetUserId}` },
        { text: user.isActive ? '❌ Block User' : '✅ Unblock User', callback_data: `toggle_block_${targetUserId}` }
      ],
      [
        { text: '👥 View Confessions', callback_data: `view_user_confessions_${targetUserId}` },
        { text: '🔙 Back to Users', callback_data: 'manage_users' }
      ]
    ]
  };

  await bot.sendMessage(chatId, fullText, { 
    parse_mode: 'Markdown',
    reply_markup: keyboard
  });
};

const handleFollowUser = async (chatId, userId, targetUserId) => {
  const currentUser = users.get(userId);
  const targetUser = users.get(targetUserId);

  if (!currentUser || !targetUser) {
    await bot.sendMessage(chatId, '❌ User not found');
    return;
  }

  if (userId === targetUserId) {
    await bot.sendMessage(chatId, '❌ You cannot follow yourself');
    return;
  }

  if (!currentUser.following) currentUser.following = [];
  if (!currentUser.following.includes(targetUserId)) {
    currentUser.following.push(targetUserId);
    users.set(userId, currentUser);
  }

  if (!targetUser.followers) targetUser.followers = [];
  if (!targetUser.followers.includes(userId)) {
    targetUser.followers.push(userId);
    users.set(targetUserId, targetUser);
  }

  await bot.sendMessage(chatId, `✅ Following $${targetUser.username || 'User'}!`);
};

const handleUnfollowUser = async (chatId, userId, targetUserId) => {
  const currentUser = users.get(userId);
  const targetUser = users.get(targetUserId);

  if (!currentUser || !targetUser) {
    await bot.sendMessage(chatId, '❌ User not found');
    return;
  }

  if (currentUser.following) {
    currentUser.following = currentUser.following.filter(id => id !== targetUserId);
    users.set(userId, currentUser);
  }

  if (targetUser.followers) {
    targetUser.followers = targetUser.followers.filter(id => id !== userId);
    users.set(targetUserId, targetUser);
  }

  await bot.sendMessage(chatId, `❌ Unfollowed $${targetUser.username || 'User'}`);
};

// ========== HELP COMMAND ========== //
const handleHelp = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const isAdmin = ADMIN_IDS.includes(userId);

  let helpMessage = `ℹ️ *JU Confession Bot Help*\n\n` +
    `*How to Confess:*\n` +
    `1. Click "📝 Send Confession"\n` +
    `2. Type your confession\n` +
    `3. Wait for admin approval\n` +
    `4. See it posted in the channel\n\n` +
    `*Features:*\n` +
    `• Anonymous confessions\n` +
    `• User profiles with $username\n` +
    `• Social features (follow/unfollow)\n` +
    `• Reputation system\n` +
    `• Achievements\n` +
    `• Daily check-ins\n` +
    `• Comment system\n` +
    `• User levels with symbols\n` +
    `• Best commenters leaderboard\n\n` +
    `*Commands:*\n` +
    `/start - Start the bot\n` +
    `/checkin - Daily check-in\n` +
    `/help - Show this help\n`;

  if (isAdmin) {
    helpMessage += `\n*⚡ Admin Commands:*\n` +
      `/admin - Admin panel\n`;
  }

  await bot.sendMessage(chatId, helpMessage, { parse_mode: 'Markdown' });
};

// ========== SETTINGS COMMAND ========== //
const handleSettings = async (msg) => {
  const chatId = msg.chat.id;
  await bot.sendMessage(chatId, 
    `⚙️ *Settings*\n\n` +
    `Settings coming soon!\n\n` +
    `Current features:\n` +
    `• Username: Set in profile\n` +
    `• Bio: Set in profile\n` +
    `• Daily check-ins\n` +
    `• Achievement tracking`,
    { parse_mode: 'Markdown' }
  );
};

// ========== COMMENT SETTINGS ========== //
const handleCommentSettings = async (chatId, userId) => {
  const user = users.get(userId);
  if (!user) {
    await bot.sendMessage(chatId, '❌ Please start the bot first with /start');
    return;
  }

  const settings = user.commentSettings || {};
  
  let settingsText = `🔒 *Comment Settings*\n\n`;
  settingsText += `Your confessions can receive comments:\n`;
  settingsText += `• From Everyone: ${settings.allowComments === 'everyone' ? '✅' : '❌'}\n`;
  settingsText += `• Only Followers: ${settings.allowComments === 'followers' ? '✅' : '❌'}\n`;
  settingsText += `• Admin Only: ${settings.allowComments === 'admin' ? '✅' : '❌'}\n\n`;
  settingsText += `Anonymous comments: ${settings.allowAnonymous ? '✅' : '❌'}\n`;
  settingsText += `Comment approval: ${settings.requireApproval ? '✅ Manual Approval' : '❌ Disabled'}\n`;

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: settings.allowComments === 'everyone' ? '✅ From Everyone' : '❌ From Everyone', callback_data: 'comment_everyone' },
          { text: settings.allowComments === 'followers' ? '✅ Only Followers' : '❌ Only Followers', callback_data: 'comment_followers' }
        ],
        [
          { text: settings.allowAnonymous ? '✅ Anonymous' : '❌ Anonymous', callback_data: 'comment_anon' },
          { text: settings.requireApproval ? '✅ Manual Approval' : '❌ Manual Approval', callback_data: 'comment_approve' }
        ],
        [
          { text: '💾 Save Settings', callback_data: 'save_comment_settings' },
          { text: '🔙 Back to Profile', callback_data: 'my_profile' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, settingsText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== VIEW MY RANK ========== //
const handleViewMyRank = async (chatId, userId) => {
  const commentCount = getCommentCount(userId);
  const levelInfo = getUserLevel(commentCount);

  // Count all users' comments
  const commentCounts = {};
  for (const commentData of comments.values()) {
    if (commentData.comments) {
      for (const comment of commentData.comments) {
        const userId = comment.userId;
        commentCounts[userId] = (commentCounts[userId] || 0) + 1;
      }
    }
  }

  const sortedUsers = Object.entries(commentCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([id, count]) => ({ id: parseInt(id), count }));

  const userRank = sortedUsers.findIndex(user => user.id === userId) + 1;

  let rankText = `🏆 *Your Comment Rank*\n\n`;
  rankText += `Level: ${levelInfo.symbol} ${levelInfo.name}\n`;
  rankText += `Comments: ${commentCount}\n`;
  rankText += `Rank: #${userRank} of ${sortedUsers.length} users\n\n`;
  rankText += `Keep commenting to climb the leaderboard!`;

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Add Comment', callback_data: 'add_comment' },
          { text: '🏆 View Rankings', callback_data: 'best_commenters' }
        ],
        [
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, rankText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== ADMIN MONITOR CHATS ========== //
const handleMonitorChats = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  let chatsText = `💬 *Monitor Private Chats*\n\n`;
  chatsText += `Recent private messages:\n\n`;

  // Show recent chat history
  const recentChats = Array.from(messageHistory.entries())
    .slice(0, 5)
    .map(([id, data]) => {
      return `• ${data.from} → ${data.to}: "${data.message.substring(0, 20)}..."\n`;
    })
    .join('');

  chatsText += recentChats || 'No recent chats to monitor.\n';

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🔄 Refresh', callback_data: 'monitor_chats' },
          { text: '🔍 Search User', callback_data: 'search_user' }
        ],
        [
          { text: '🔙 Admin Menu', callback_data: 'admin_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, chatsText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== ADMIN ADD ADMIN ========== //
const handleAddAdmin = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  await bot.sendMessage(chatId, 
    `👤 *Add New Admin*\n\nEnter user ID to make admin:\n(Use @userinfobot to get user ID)\n\nUser ID: ___________\n\nPermissions:\n✅ View Chats\n✅ Manage Users\n✅ Approve Confessions\n✅ Block Users\n✅ Add Admins\n✅ Maintenance Mode`
  );
};

// ========== ADMIN MAINTENANCE MODE ========== //
const handleEnableMaintenance = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  maintenanceMode = true;
  await bot.sendMessage(chatId, '🔧 Maintenance Mode: ✅ Enabled\n\nThe bot is now under maintenance.');
};

const handleDisableMaintenance = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  maintenanceMode = false;
  await bot.sendMessage(chatId, '🔧 Maintenance Mode: ❌ Disabled\n\nThe bot is now operational.');
};

// ========== ADMIN MESSAGE USER ========== //
const handleMessageUser = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  await bot.sendMessage(chatId, 
    `✉️ *Message User*\n\nEnter user ID or username:\n\nUser ID: ___________\n\nMessage Type:\n• Private Message\n• Broadcast\n\nMessage Content:\nType your message here...`
  );
};

// ========== ADMIN BROADCAST MESSAGE ========== //
const handleBroadcastMessage = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  await bot.sendMessage(chatId, 
    `📢 *Broadcast Message*\n\nMessage Type:\n• To All Users\n• To Active Users\n• To Verified Users\n\nMessage Content:\nType your broadcast message...`
  );
};

// ========== ADMIN BOT SETTINGS ========== //
const handleBotSettings = async (chatId, userId) => {
  if (!isAdmin(userId)) {
    await bot.sendMessage(chatId, '❌ Access denied');
    return;
  }

  await bot.sendMessage(chatId, 
    `⚙️ *Bot Settings*\n\n• Maintenance Mode\n• User Limits\n• Rate Limits\n• Channel Settings\n• Admin Permissions\n• Message Templates\n\nUse admin panel for configuration.`
  );
};

// ========== MESSAGE HANDLER ========== //
const handleMessage = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text;

  if (!text) return;

  if (maintenanceMode && !isAdmin(userId)) {
    await bot.sendMessage(chatId, '⚠️ Maintenance Mode Active\n\nThe bot is currently under maintenance. Please try again later.');
    return;
  }

  const userState = userStates.get(userId);
  if (userState && userState.state === 'awaiting_confession') {
    await handleConfessionSubmission(msg, text);
    userStates.delete(userId);
    return;
  }

  if (userState && userState.state === 'awaiting_comment') {
    await handleAddComment(chatId, userState.confessionId, text);
    userStates.delete(userId);
    return;
  }

  if (userState && userState.state === 'awaiting_username') {
    if (text.length < 3 || text.length > 20 || !/^[a-zA-Z0-9_]+$/.test(text)) {
      await bot.sendMessage(chatId, '❌ Invalid username. Use 3-20 characters (letters, numbers, underscores only).');
      return;
    }

    const existingUser = Array.from(users.values()).find(u => u.username === text && u.telegramId !== userId);
    if (existingUser) {
      await bot.sendMessage(chatId, '❌ Username already taken. Choose another one.');
      return;
    }

    const user = users.get(userId);
    if (user) {
      user.username = text;
      users.set(userId, user);
      await bot.sendMessage(chatId, `✅ Username updated to $${text}`);
    }
    userStates.delete(userId);
    return;
  }

  if (userState && userState.state === 'awaiting_bio') {
    if (text.length > 100) {
      await bot.sendMessage(chatId, '❌ Bio too long. Maximum 100 characters.');
      return;
    }

    const user = users.get(userId);
    if (user) {
      user.bio = text;
      users.set(userId, user);
      await bot.sendMessage(chatId, '✅ Bio updated successfully!');
    }
    userStates.delete(userId);
    return;
  }

  if (userState && userState.state === 'awaiting_rejection_reason' && isAdmin(userId)) {
    const confessionId = userState.confessionId;
    const confession = confessions.get(confessionId);
    
    if (confession) {
      confession.status = 'rejected';
      confession.rejectionReason = text;
      confessions.set(confessionId, confession);

      await notifyUser(confession.userId, 0, 'rejected', text);
      
      await bot.sendMessage(chatId, `✅ Confession rejected.`);
    }
    userStates.delete(userId);
    return;
  }

  if (text.startsWith('/')) {
    switch (text) {
      case '/start':
        await handleStart(msg);
        break;
      case '/checkin':
        await handleCheckin(msg);
        break;
      case '/admin':
        await handleAdmin(msg);
        break;
      case '/help':
        await handleHelp(msg);
        break;
      default:
        await showMainMenu(chatId);
    }
  } else {
    switch (text) {
      case '📝 Send Confession':
        await handleSendConfession(msg);
        break;
      case '👤 My Profile':
        await handleMyProfile(msg);
        break;
      case '🔥 Trending':
        await handleTrending(msg);
        break;
      case '🎯 Daily Check-in':
        await handleCheckin(msg);
        break;
      case '🏷️ Hashtags':
        await handleHashtags(msg);
        break;
      case '🏆 Best Commenters':
        await handleBestCommenters(msg);
        break;
      case '🔍 Browse Users':
        await handleBrowseUsers(msg);
        break;
      case 'ℹ️ About Us':
        await handleAbout(msg);
        break;
      case '📌 Rules':
        await handleRules(msg);
        break;
      case '⚙️ Settings':
        await handleSettings(msg);
        break;
      default:
        await showMainMenu(chatId);
    }
  }
};

// ========== VERCEL HANDLER ========== //
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    return res.status(200).json({
      status: 'online',
      message: 'JU Confession Bot is running on Vercel!',
      timestamp: new Date().toISOString(),
      stats: {
        users: users.size,
        confessions: confessions.size,
        comments: comments.size,
        maintenanceMode: maintenanceMode
      }
    });
  }

  if (req.method === 'POST') {
    try {
      const update = req.body;

      if (update.message) {
        await handleMessage(update.message);
      } else if (update.callback_query) {
        await handleCallbackQuery(update.callback_query);
      }

      return res.status(200).json({ ok: true });
    } catch (error) {
      console.error('Error processing update:', error);
      return res.status(200).json({ error: 'Internal server error', acknowledged: true });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
};

console.log('✅ JU Confession Bot configured for Vercel!');
