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

let confessionNumberCounter = 1;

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
  // Keep only recent timestamps
  const windowStart = now - 30000; // 30 seconds
  const filtered = userLimits.filter(ts => ts > windowStart);
  userRateLimits.set(userId, filtered);
}

// ========== MAIN MENU ========== //
const showMainMenu = async (chatId) => {
  const options = {
    reply_markup: {
      keyboard: [
        [{ text: '📝 Send Confession' }, { text: '👤 My Profile' }],
        [{ text: '🔥 Trending' }, { text: '🎯 Daily Check-in' }],
        [{ text: '🏷️ Hashtags' }, { text: '🏆 Achievements' }],
        [{ text: '⚙️ Settings' }, { text: 'ℹ️ About Us' }],
        [{ text: '🔍 Browse Users' }, { text: '📌 Rules' }]
      ],
      resize_keyboard: true
    }
  };

  const user = users.get(chatId) || {};
  const reputation = user.reputation || 0;
  const streak = user.dailyStreak || 0;

  await bot.sendMessage(chatId,
    `🤫 *JU Confession Bot*\n\n` +
    `👤 Profile: ${user.username || 'Not set'}\n` +
    `⭐ Reputation: ${reputation}\n` +
    `🔥 Streak: ${streak} days\n\n` +
    `Choose an option below:`,
    { parse_mode: 'Markdown', ...options }
  );
};

// ========== START COMMAND ========== //
const handleStart = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const args = msg.text.split(' ')[1];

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
      isActive: true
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

  const profileText = `👤 *Your Profile*\n\n`;
  const username = user.username ? `**Username:** @${user.username}\n` : `**Username:** Not set\n`;
  const bio = user.bio ? `**Bio:** ${user.bio}\n` : `**Bio:** Not set\n`;
  const followers = `**Followers:** ${user.followers?.length || 0}\n`;
  const following = `**Following:** ${user.following?.length || 0}\n`;
  const confessions = `**Total Confessions:** ${user.totalConfessions || 0}\n`;
  const reputation = `**Reputation:** ${user.reputation || 0}\n`;
  const achievements = `**Achievements:** ${user.achievements?.length || 0}\n`;
  const streak = `**Daily Streak:** ${user.dailyStreak || 0} days\n`;
  const joinDate = `**Member Since:** ${new Date(user.joinedAt).toLocaleDateString()}\n`;

  const fullText = profileText + username + bio + followers + following + confessions + reputation + achievements + streak + joinDate;

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Set Username', callback_data: 'set_username' },
          { text: '📝 Set Bio', callback_data: 'set_bio' }
        ],
        [
          { text: '👥 Followers', callback_data: 'show_followers' },
          { text: '👥 Following', callback_data: 'show_following' }
        ],
        [
          { text: '🏆 View Achievements', callback_data: 'view_achievements' },
          { text: '🔍 Browse Users', callback_data: 'browse_users' }
        ],
        [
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

// ========== TRENDING CONFESSIONS ========== //
const handleTrending = async (msg) => {
  const chatId = msg.chat.id;
  
  // Get approved confessions with most comments (trending)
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
  
  // Count hashtags from approved confessions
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

// ========== ACHIEVEMENTS ========== //
const handleAchievements = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const user = users.get(userId);

  if (!user) {
    await bot.sendMessage(chatId, '❌ Please start the bot first with /start');
    return;
  }

  const achievements = user.achievements || [];

  if (achievements.length === 0) {
    await bot.sendMessage(chatId, 
      `🏆 *Your Achievements*\n\nNo achievements yet. Start using the bot to unlock achievements!`
    );
    return;
  }

  let achievementsText = `🏆 *Your Achievements*\n\n`;

  const achievementNames = {
    'first_confession': 'First Confession',
    'ten_confessions': 'Confession Master',
    'fifty_followers': 'Popular User',
    'week_streak': 'Week Streak'
  };

  achievements.forEach(achievement => {
    achievementsText += `• ${achievementNames[achievement] || achievement}\n`;
  });

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🎯 Daily Check-in', callback_data: 'daily_checkin' },
          { text: '📝 Send Confession', callback_data: 'send_confession' }
        ],
        [
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, achievementsText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== BROWSE USERS ========== //
const handleBrowseUsers = async (msg) => {
  const chatId = msg.chat.id;
  
  const allUsers = Array.from(users.values())
    .filter(user => user.username && user.isActive !== false)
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

    usersText += `• @${name} (${reputation}⭐, ${followers} followers)\n`;
    usersText += `  ${bio}\n\n`;

    keyboard.push([
      { text: `👤 View @${name}`, callback_data: `view_profile_${user.telegramId}` }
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
  const text = `ℹ️ *About Us*\n\nThis is an anonymous confession platform for JU students.\n\nFeatures:\n• Anonymous confessions\n• Admin approval system\n• User profiles\n• Social features\n• Comment system\n• Reputation system\n• Achievements\n• Daily check-ins\n\n100% private and secure.`;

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
      confessionNumber: confessionNumber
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
  const message = `#${number}\n\n${text}\n\n💬 *Comments:* 0`;

  try {
    // Send SINGLE message with comment button
    await bot.sendMessage(CHANNEL_ID, message, {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [
            { 
              text: '👁️‍🗨️ View/Add Comments', 
              url: `https://t.me/${BOT_USERNAME}?start=comments_${confessionId}`
            }
          ]
        ]
      }
    });

    // Create comment section
    comments.set(confessionId, {
      confessionId: confessionId,
      confessionNumber: number,
      confessionText: text,
      comments: [],
      totalComments: 0
    });
    
    console.log(`✅ Confession #${number} posted to channel successfully`);
    
  } catch (error) {
    console.error('❌ Channel post error:', error);
    
    // Log specific error details for debugging
    if (error.response && error.response.body) {
      console.error('Telegram API Error Details:', error.response.body);
    }
  }
};


// ========== NOTIFY USER ========== //
const notifyUser = async (userId, number, status, reason = '') => {
  try {
    let message = '';
    if (status === 'approved') {
      message = `🎉 *Your Confession #${number} was approved!*\n\nIt has been posted to the channel.\n\n⭐ +10 reputation points`;
    } else {
      message = `❌ *Confession Not Approved*\n\nReason: ${reason}\n\nYou can submit a new one.`;
    }

    await bot.sendMessage(userId, message, { parse_mode: 'Markdown' });
  } catch (error) {
    console.error('User notify error:', error);
  }
};

// ========== VIEW COMMENTS ========== //
const handleViewComments = async (chatId, confessionId) => {
  const commentData = comments.get(confessionId);
  
  if (!commentData) {
    await bot.sendMessage(chatId, '❌ Confession not found.');
    return;
  }

  const commentList = commentData.comments || [];
  
  let commentText = `💬 Comments for Confession #${commentData.confessionNumber}\n\n`;
  
  if (commentList.length === 0) {
    commentText += 'No comments yet. Be the first to comment!\n\n';
  } else {
    commentText += `Total Comments: ${commentList.length}\n\n`;
    commentList.forEach((comment, index) => {
      commentText += `${index + 1}. ${comment.text}\n`;
      commentText += `   - ${comment.timestamp}\n\n`;
    });
  }

  const keyboard = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📝 Add Comment', callback_data: `add_comment_${confessionId}` },
          { text: '🔄 Refresh', callback_data: `refresh_comments_${confessionId}` }
        ],
        [
          { text: '🎯 Daily Check-in', callback_data: 'daily_checkin' },
          { text: '🔙 Back to Menu', callback_data: 'back_to_menu' }
        ]
      ]
    }
  };

  await bot.sendMessage(chatId, commentText, { 
    parse_mode: 'Markdown',
    ...keyboard
  });
};

// ========== ADD COMMENT ========== //
const handleAddComment = async (chatId, confessionId, commentText) => {
  const userId = chatId; // In this context, chatId is the user's ID
  
  if (!commentText || commentText.trim().length < 3) {
    await bot.sendMessage(chatId, '❌ Comment too short. Minimum 3 characters.');
    return;
  }

  // Check rate limit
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

  // Update confession total comments
  const confession = confessions.get(confessionId);
  if (confession) {
    confession.totalComments = commentData.totalComments;
    confessions.set(confessionId, confession);
  }

  // Record comment for rate limiting
  recordComment(userId);

  // Update user reputation
  const user = users.get(userId);
  if (user) {
    user.reputation = (user.reputation || 0) + 5;
    users.set(userId, user);
  }

  await bot.sendMessage(chatId, '✅ Comment added successfully!');
  
  // Show updated comments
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

  try {
    // Handle different callback types
    if (data.startsWith('approve_')) {
      const confessionId = data.replace('approve_', '');
      await handleApproveConfession(chatId, userId, confessionId, callbackQuery.id);
    } else if (data.startsWith('reject_')) {
      const confessionId = data.replace('reject_', '');
      await handleRejectConfession(chatId, userId, confessionId, callbackQuery.id);
    } else if (data.startsWith('add_comment_')) {
      const confessionId = data.replace('add_comment_', '');
      await handleStartComment(chatId, confessionId, callbackQuery.id);
    } else if (data.startsWith('refresh_comments_')) {
      const confessionId = data.replace('refresh_comments_', '');
      await handleViewComments(chatId, confessionId);
    } else if (data.startsWith('view_profile_')) {
      const targetUserId = parseInt(data.replace('view_profile_', ''));
      await handleViewProfile(chatId, targetUserId, callbackQuery.id);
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
      await handleShowFollowers(chatId, userId);
    } else if (data === 'show_following') {
      await handleShowFollowing(chatId, userId);
    } else if (data === 'view_achievements') {
      await handleAchievements({ chat: { id: chatId }, from: { id: userId } });
    } else if (data === 'browse_users') {
      await handleBrowseUsers({ chat: { id: chatId }, from: { id: userId } });
    } else if (data.startsWith('view_user_')) {
      const targetUserId = parseInt(data.replace('view_user_', ''));
      await handleViewUser(chatId, userId, targetUserId);
    } else if (data.startsWith('follow_')) {
      const targetUserId = parseInt(data.replace('follow_', ''));
      await handleFollowUser(chatId, userId, targetUserId);
    } else if (data.startsWith('unfollow_')) {
      const targetUserId = parseInt(data.replace('unfollow_', ''));
      await handleUnfollowUser(chatId, userId, targetUserId);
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

  // Update user reputation
  const user = users.get(confession.userId);
  if (user) {
    user.reputation = (user.reputation || 0) + 10;
    users.set(confession.userId, user);
  }

  // Post to channel
  await postToChannel(confession.text, confession.confessionNumber, confessionId);

  // Notify user
  await notifyUser(confession.userId, confession.confessionNumber, 'approved');

  await bot.editMessageText(
    `✅ *Confession #${confession.confessionNumber} Approved!*\n\nPosted to channel successfully.`,
    { 
      chat_id: chatId,
      message_id: message.message_id,
      parse_mode: 'Markdown'
    }
  );
  
  await bot.answerCallbackQuery(callbackQueryId, { text: 'Approved!' });
};

const handleRejectConfession = async (chatId, userId, confessionId, callbackQueryId) => {
  if (!isAdmin(userId)) {
    await bot.answerCallbackQuery(callbackQueryId, { text: '❌ Access denied' });
    return;
  }

  // Store rejection state
  userStates.set(userId, {
    state: 'awaiting_rejection_reason',
    confessionId: confessionId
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

  const profileText = `👤 *Profile*\n\n`;
  const username = targetUser.username ? `**Username:** @${targetUser.username}\n` : '';
  const bio = targetUser.bio ? `**Bio:** ${targetUser.bio}\n` : `**Bio:** No bio\n`;
  const followers = `**Followers:** ${targetUser.followers?.length || 0}\n`;
  const following = `**Following:** ${targetUser.following?.length || 0}\n`;
  const confessions = `**Confessions:** ${targetUser.totalConfessions || 0}\n`;
  const reputation = `**Reputation:** ${targetUser.reputation || 0}⭐\n`;
  const achievements = `**Achievements:** ${targetUser.achievements?.length || 0}\n`;
  const joinDate = `**Member Since:** ${new Date(targetUser.joinedAt).toLocaleDateString()}\n`;

  const fullText = profileText + username + bio + followers + following + confessions + reputation + achievements + joinDate;

  const isFollowing = currentUser?.following?.includes(targetUserId);
  
  const keyboard = [
    [isFollowing 
      ? { text: '✅ Following', callback_data: `unfollow_${targetUserId}` }
      : { text: '➕ Follow', callback_data: `follow_${targetUserId}` }
    ]
  ];
  
  keyboard.push([{ text: '🔙 Back to Menu', callback_data: 'back_to_menu' }]);

  await bot.editMessageText(fullText, { 
    chat_id: chatId,
    message_id: message.message_id,
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: keyboard }
  });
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
      { text: `🔍 View @${username}`, callback_data: `view_user_${id}` }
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
  const keyboard = [];

  for (const conf of pendingConfessions) {
    const user = users.get(conf.userId);
    const username = user?.username ? `@${user.username}` : `ID: ${conf.userId}`;
    
    confessionsText += `• From: ${username}\n`;
    confessionsText += `  Confession: "${conf.text.substring(0, 50)}${conf.text.length > 50 ? '...' : ''}"\n\n`;
    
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

  const statsText = `📊 *Bot Statistics*\n\n`;
  const usersStat = `**Total Users:** ${totalUsers}\n`;
  const confessionsStat = `**Total Confessions:** ${totalConfessions}\n`;
  const pendingStat = `**Pending Confessions:** ${pendingConfessions}\n`;
  const approvedStat = `**Approved Confessions:** ${approvedConfessions}\n`;
  const rejectedStat = `**Rejected Confessions:** ${rejectedConfessions}\n`;

  const fullText = statsText + usersStat + confessionsStat + pendingStat + approvedStat + rejectedStat;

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
    `📝 *Set Username*\n\nEnter your desired username (without @):\n\nMust be 3-20 characters, letters/numbers/underscores only.`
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

const handleShowFollowers = async (chatId, userId) => {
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
    const name = follower?.username || 'Anonymous';
    followersText += `• @${name}\n`;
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

const handleShowFollowing = async (chatId, userId) => {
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
    const name = followee?.username || 'Anonymous';
    followingText += `• @${name}\n`;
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

  const text = `👤 *User Details*\n\n`;
  const id = `**User ID:** ${user.telegramId}\n`;
  const username = user.username ? `**Username:** @${user.username}\n` : '';
  const bio = user.bio ? `**Bio:** ${user.bio}\n` : '';
  const followers = `**Followers:** ${user.followers?.length || 0}\n`;
  const following = `**Following:** ${user.following?.length || 0}\n`;
  const confessions = `**Confessions:** ${user.totalConfessions || 0}\n`;
  const reputation = `**Reputation:** ${user.reputation || 0}\n`;
  const achievements = `**Achievements:** ${user.achievements?.length || 0}\n`;
  const status = `**Status:** ${user.isActive ? '✅ Active' : '❌ Blocked'}\n`;
  const joinDate = `**Join Date:** ${new Date(user.joinedAt).toLocaleDateString()}\n`;

  const fullText = text + id + username + bio + followers + following + confessions + reputation + achievements + status + joinDate;

  const keyboard = {
    inline_keyboard: [
      [
        { text: '✉️ Message User', callback_data: `message_${targetUserId}` },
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

  // Add to current user's following
  if (!currentUser.following) currentUser.following = [];
  if (!currentUser.following.includes(targetUserId)) {
    currentUser.following.push(targetUserId);
    users.set(userId, currentUser);
  }

  // Add to target user's followers
  if (!targetUser.followers) targetUser.followers = [];
  if (!targetUser.followers.includes(userId)) {
    targetUser.followers.push(userId);
    users.set(targetUserId, targetUser);
  }

  await bot.sendMessage(chatId, '✅ Following!');
};

const handleUnfollowUser = async (chatId, userId, targetUserId) => {
  const currentUser = users.get(userId);
  const targetUser = users.get(targetUserId);

  if (!currentUser || !targetUser) {
    await bot.sendMessage(chatId, '❌ User not found');
    return;
  }

  // Remove from current user's following
  if (currentUser.following) {
    currentUser.following = currentUser.following.filter(id => id !== targetUserId);
    users.set(userId, currentUser);
  }

  // Remove from target user's followers
  if (targetUser.followers) {
    targetUser.followers = targetUser.followers.filter(id => id !== userId);
    users.set(targetUserId, targetUser);
  }

  await bot.sendMessage(chatId, '❌ Unfollowed');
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
    `• User profiles\n` +
    `• Reputation system\n` +
    `• Achievements\n` +
    `• Daily check-ins\n` +
    `• Comment system\n\n` +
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

// ========== MESSAGE HANDLER ========== //
const handleMessage = async (msg) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text;

  if (!text) return;

  // Check if user is waiting for confession input
  const userState = userStates.get(userId);
  if (userState && userState.state === 'awaiting_confession') {
    await handleConfessionSubmission(msg, text);
    userStates.delete(userId);
    return;
  }

  // Check if user is waiting for comment input
  if (userState && userState.state === 'awaiting_comment') {
    await handleAddComment(chatId, userState.confessionId, text);
    userStates.delete(userId);
    return;
  }

  // Check if user is setting username
  if (userState && userState.state === 'awaiting_username') {
    if (text.length < 3 || text.length > 20 || !/^[a-zA-Z0-9_]+$/.test(text)) {
      await bot.sendMessage(chatId, '❌ Invalid username. Use 3-20 characters (letters, numbers, underscores only).');
      return;
    }

    // Check if username already exists
    const existingUser = Array.from(users.values()).find(u => u.username === text && u.telegramId !== userId);
    if (existingUser) {
      await bot.sendMessage(chatId, '❌ Username already taken. Choose another one.');
      return;
    }

    const user = users.get(userId);
    if (user) {
      user.username = text;
      users.set(userId, user);
      await bot.sendMessage(chatId, `✅ Username updated to @${text}`);
    }
    userStates.delete(userId);
    return;
  }

  // Check if user is setting bio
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

  // Check if admin is providing rejection reason
  if (userState && userState.state === 'awaiting_rejection_reason') {
    const confessionId = userState.confessionId;
    const confession = confessions.get(confessionId);
    
    if (confession) {
      confession.status = 'rejected';
      confession.rejectionReason = text;
      confessions.set(confessionId, confession);

      // Notify user
      await notifyUser(confession.userId, 0, 'rejected', text);
      
      await bot.sendMessage(chatId, `✅ Confession rejected.`);
    }
    userStates.delete(userId);
    return;
  }

  // Handle commands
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
    // Handle keyboard commands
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
      case '🏆 Achievements':
        await handleAchievements(msg);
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
      case '📋 My Products': // For compatibility with main menu
      case '📞 Contact Admin':
        await showMainMenu(chatId);
        break;
      default:
        await showMainMenu(chatId);
    }
  }
};

// ========== VERCEL HANDLER ========== //
module.exports = async (req, res) => {
  // Set CORS headers
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version');

  // Handle preflight requests
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // Handle GET requests (for webhook setup and health checks)
  if (req.method === 'GET') {
    return res.status(200).json({
      status: 'online',
      message: 'JU Confession Bot is running on Vercel!',
      timestamp: new Date().toISOString(),
      stats: {
        users: users.size,
        confessions: confessions.size,
        comments: comments.size
      }
    });
  }

  // Handle POST requests (Telegram webhook updates)
  if (req.method === 'POST') {
    try {
      const update = req.body;

      // Handle different update types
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

  // Method not allowed
  return res.status(405).json({ error: 'Method not allowed' });
};

console.log('✅ JU Confession Bot configured for Vercel!');
