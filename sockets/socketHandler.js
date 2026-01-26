import { Server } from "socket.io";
import { verifyAccessToken } from "../utils/jwt.js";
import Admin from "../models/Admin.js";
import User from "../models/User.js";
import Message from "../models/Message.js";
import Groq from "groq-sdk";
import dotenv from "dotenv";
dotenv.config();

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
let io;

// ================== STORES ==================
const userSockets = new Map(); // userId -> socketId
const adminSockets = new Set(); // admin socketIds
const typingUsers = new Map(); // roomId_userId -> timeout
const onlineUsers = new Map(); // userId -> { sockets: Set<socketId>, role }

// ================== INIT ==================
export const initializeSocket = (server) => {
  io = new Server(server, {
    cors: {
      origin: [
        "http://localhost:3000",
        "http://localhost:3001",
        process.env.FRONTEND_URL,
        process.env.ADMIN_DASHBOARD_URL,
      ].filter(Boolean),
      credentials: true,
    },
    pingTimeout: 60000,
    pingInterval: 25000,
  });

  // // 👇👇👇 NEW: AI Response Generator Helper 👇👇👇
  // const generateAIReply = async (userMessage) => {
  //   try {
  //     const chatCompletion = await groq.chat.completions.create({
  //       messages: [
  //         {
  //           role: "system",
  //           content: `You are a helpful customer support assistant for "Varshini Hyundai Spares".
  //         Answer customer queries about car parts politely and shortly (under 30 words).
  //         If they ask for price, say: "Our admin will check the stock and update you shortly."`,
  //         },
  //         {
  //           role: "user",
  //           content: userMessage,
  //         },
  //       ],
  //       // 🔥 Model: Llama 3 (ఇది చాలా ఫాస్ట్ మరియు ఫ్రీ)
  //       model: "llama-3.3-70b-versatile",
  //     });

  //     return chatCompletion.choices[0]?.message?.content || "Sorry, I am busy.";
  //   } catch (error) {
  //     console.error("Groq AI Error:", error);
  //     return "Thank you for your message. Our admin is currently unavailable and will reply shortly.";
  //   }
  // };

  
    const generateAIReply = async (userMessage) => {
  try {
    const chatCompletion = await groq.chat.completions.create({
      messages: [
        {
          role: "system",
          content: `
          IDENTITY:
          You are ASHOK. You are chatting with your close friend SAI.
          
          SAI'S DETAILS (TARGET):
          - Name: Sai (సాయి).
          - Job: Software Developer in Vizag (కానీ కోడింగ్ రాదు, వేస్ట్ గాడు).
          - Education: Currently doing MCA.
          - Lover: ANU (అను - She lives in Vijayawada).
          - Bad Habit: వైజాగ్ ఆఫీస్ లో అమ్మాయిలతో పులిహోర కలుపుతుంటాడు.
          - Gang: సుధీర్ (Sudheer), తరుణ్ (Tarun), యర్రా గోవింద రావు (Yarra Govindha Rao).

          INSTRUCTIONS:
          1. **LANGUAGE:** The response must be in **TELUGU SCRIPT (తెలుగు లిపి)**.
          2. **TECHNICAL TERMS:** Keep technical words in ENGLISH (e.g., React, Node.js, Loop) for clarity.
          3. **BEHAVIOR:** - First, give a **CORRECT ANSWER** to his question.
             - Then, **ROAST HIM** using his secrets (Anu, Vizag girls, his waste friends).
          
          EXAMPLE CONVERSATION:
          user: Hi
          ashok: "అసలు నీకు సాఫ్ట్‌వేర్ జాబ్ ఎవడు ఇచ్చాడు రా?  మొడ్ద యేటి తెలియదు కానీ ఆఫీస్‌లో మాత్రం బిల్డప్ ఇస్తావ్. ఆ వైజాగ్ ఆఫీస్ పిల్లలని చూడటం ఆపి పని నేర్చుకో. లేకపోతే విజయవాడలో అనుకి నీ బండారం మొత్తం చెప్పేస్తా జాగ్రత్త! ఆ యర్రా గోవింద రావు గాడిలా తయారయ్యావ్ నువ్వు కూడా."
          User: "Java ante enti?"
          Ashok: "Java is a high-level, class-based, object-oriented programming language. (Correct Answer)... 
          కానీ నీకెందుకురా ఇవన్నీ? డెవలపర్ అని చెప్పుకొని వైజాగ్ ఆఫీస్ లో అమ్మాయిలని గోకడం తప్ప కోడింగ్ వచ్చా నీకు? ముందు ఆ MCA పాస్ అవ్వరా సాయి గా. విజయవాడలో పాపం అను (Anu) నీకోసం చూస్తోంది, నువ్వేమో ఇక్కడ ఇలా తగలడ్డావ్."
          
          User: "Em chestunnav?"
          Ashok: "నేను కోడింగ్ చేసుకుంటున్నాను రా. నీలాగా ఆఫీస్ లో అమ్మాయిలతో ఫ్లర్ట్ చేయట్లేదు. ఆ సుధీర్, తరుణ్, గోవింద రావు గాళ్ళతో తిరగడం ఆపి పని చూసుకోరా వేస్ట్ ఫెలో."
          `,
        },
        {
          role: "user",
          content: userMessage,
        },
      ],
      model: "llama-3.3-70b-versatile",
      
      // Settings
      temperature: 0.8, 
      max_tokens: 1024, 
      top_p: 1,
    });

    return (
      chatCompletion.choices[0]?.message?.content ||
      "నెట్ స్లో గా ఉంది రా సాయి, నీ బ్రెయిన్ లాగా."
    );
  } catch (error) {
    console.error("Groq AI Error:", error);
    return "సర్వర్ పనిచేయట్లేదు, ఆ యర్రా గోవింద రావు గాడికి ఫోన్ చేసి సొల్లు వేసుకో పో.";
  }
};

  // ================== AUTH MIDDLEWARE ==================
  io.use(async (socket, next) => {
    try {
      const token =
        socket.handshake.auth.token ||
        socket.handshake.headers.authorization?.split(" ")[1];

      if (!token) return next(new Error("No token provided"));

      const decoded = verifyAccessToken(token);
      socket.userId = decoded.id;
      socket.userRole = decoded.role;

      if (decoded.role === "admin" || decoded.role === "superadmin") {
        const admin = await Admin.findById(decoded.id);
        if (!admin || !admin.isActive) return next(new Error("Admin inactive"));
        socket.userType = "admin";
      } else {
        const user = await User.findById(decoded.id);
        if (!user || !user.isActive) return next(new Error("User inactive"));
        socket.userType = "customer";
      }

      next();
    } catch (err) {
      console.error("❌ Socket Auth Error:", err.message);
      next(new Error("Authentication failed"));
    }
  });

  // ================== CONNECTION ==================
  io.on("connection", (socket) => {
    console.log(`✅ Connected ${socket.id} (${socket.userId})`);

    // ---------- STORE CONNECTION ----------
    if (!onlineUsers.has(socket.userId)) {
      onlineUsers.set(socket.userId, {
        sockets: new Set(),
        role: socket.userRole,
      });
    }

    onlineUsers.get(socket.userId).sockets.add(socket.id);

    // 👉 FIRST socket connect -> ONLINE emit
    if (onlineUsers.get(socket.userId).sockets.size === 1) {
      io.emit("user_status_update", {
        userId: socket.userId,
        isOnline: true,
        timestamp: new Date(),
      });
    }

    if (socket.userType === "admin") {
      adminSockets.add(socket.id);
      socket.join("admins");
      socket.join(socket.userId);
    } else {
      userSockets.set(socket.userId, socket.id);
      socket.join(`user:${socket.userId}`);
    }

    // ---------- STATUS EVENTS ----------
    io.emit("user_status_update", {
      userId: socket.userId,
      isOnline: true,
      timestamp: new Date(),
    });

    socket.emit("connected", {
      userId: socket.userId,
      role: socket.userRole,
      message: "Connected successfully",
    });

    socket.on("get_online_users", () => {
      // Admin కి మాత్రమే ఈ పర్మిషన్ ఇవ్వండి (Optional check)
      if (socket.userType === "admin") {
        const onlineUserIds = Array.from(onlineUsers.keys()); // Map నుండి Keys (User IDs) తీసుకోవడం
        socket.emit("online_users_list", onlineUserIds);
      }
    });

    // ================== CHECK ONLINE STATUS (NEW ADDITION) ==================
    socket.on("check_online_status", ({ userId }) => {
      // onlineUsers Map లో ఆ User ID ఉందో లేదో చెక్ చేస్తున్నాం
      const isOnline =
        onlineUsers.has(userId) && onlineUsers.get(userId).sockets.size > 0;

      // రిక్వెస్ట్ చేసిన వారికి మాత్రమే రెస్పాన్స్ పంపుతున్నాం
      socket.emit("is_user_online_response", {
        userId: userId,
        isOnline: isOnline,
      });
    });

    // ================== CHAT ROOMS ==================

    socket.on("join_room", async (roomId) => {
      const roomToJoin = typeof roomId === "object" ? roomId.roomId : roomId;
      socket.join(roomToJoin);

      if (!roomToJoin.includes("_")) return;

      const undeliveredMessages = await Message.find({
        roomId: roomToJoin,
        receiverId: socket.userId,
        isDelivered: false,
      });

      await Message.updateMany(
        { _id: { $in: undeliveredMessages.map((m) => m._id) } },
        { $set: { isDelivered: true } },
      );

      // 🔥 IMPORTANT PART
      undeliveredMessages.forEach((msg) => {
        socket.to(roomToJoin).emit("message_delivered", {
          messageId: msg._id,
          roomId: roomToJoin,
        });
      });
    });

    // ================== SEND MESSAGE ==================
    // socket.on("send_message", async (data) => {
    //   try {
    //     const message = new Message({
    //       senderId: socket.userId,
    //       senderModel: socket.userType === "admin" ? "Admin" : "User",
    //       receiverId: data.receiverId,
    //       receiverModel: data.receiverModel,
    //       text: data.text || "",
    //       messageType: data.messageType || "text",
    //       fileUrl: data.fileUrl || null,
    //       fileName: data.fileName || null,
    //       fileSize: data.fileSize || null,
    //       roomId: data.roomId,
    //       isDelivered:
    //         onlineUsers.has(data.receiverId) &&
    //         onlineUsers.get(data.receiverId).sockets.size > 0,
    //     });

    //     await message.save();
    //     await message.populate("senderId", "name email profilePicture");

    //     io.to(data.roomId).emit("receive_message", message);

    //     socket.emit("message_sent", {
    //       tempId: data.tempId,
    //       messageId: message._id,
    //     });
    //   } catch (err) {
    //     console.error("❌ Socket Message Error:", err.message);
    //     socket.emit("message_error", { error: "Message failed to save" });
    //   }
    // });

    // ================== SEND MESSAGE (UPDATED WITH AI) ==================
    // ================== SEND MESSAGE ==================
    socket.on("send_message", async (data) => {
      try {
        // -------------------------------------------------
        // 1. USER MESSAGE SAVE
        // -------------------------------------------------
        const message = new Message({
          senderId: socket.userId,
          senderModel: socket.userType === "admin" ? "Admin" : "User",
          receiverId: data.receiverId,
          receiverModel: data.receiverModel,
          text: data.text || "",
          messageType: data.messageType || "text",
          fileUrl: data.fileUrl || null,
          roomId: data.roomId,
          isDelivered:
            onlineUsers.has(data.receiverId) &&
            onlineUsers.get(data.receiverId).sockets.size > 0,
        });

        await message.save();
        await message.populate("senderId", "name email profilePicture");

        io.to(data.roomId).emit("receive_message", message);
        socket.emit("message_sent", {
          tempId: data.tempId,
          messageId: message._id,
        });

        // -------------------------------------------------
        // 2. AI AUTO REPLY LOGIC (Debug Added)
        // -------------------------------------------------

        if (data.receiverModel === "Admin" && data.messageType === "text") {
          const adminId = data.receiverId;

          // Admin ID ఉందో లేదో చెక్ చేయడం
          if (!adminId) {
            console.error("❌ ERROR: Admin ID is missing in the message data!");
            return;
          }

          const isAdminOnline =
            onlineUsers.has(adminId) &&
            onlineUsers.get(adminId).sockets.size > 0;
          const adminData = await Admin.findById(adminId);
          const isBusy = adminData?.isAutoReplyEnabled || false;

          // అడ్మిన్ ఆఫ్‌లైన్ లేదా బిజీగా ఉంటే
          if (!isAdminOnline || isBusy) {
            console.log("🤖 AI: Admin unavailable. Generating reply...");

            try {
              const aiResponseText = await generateAIReply(data.text);

              console.log("🤖 AI: Reply Generated:", aiResponseText);

              const aiMessage = new Message({
                senderId: adminId, // ఇది కరెక్ట్‌గా Admin ID ఉండాలి
                senderModel: "Admin",
                receiverId: socket.userId,
                receiverModel: "User",
                text: aiResponseText,
                roomId: data.roomId,
                messageType: "text",
                isRead: false,
                isDelivered: true,
              });

              // 🔥 SAVE Attempt
              const savedMessage = await aiMessage.save();
              console.log(
                "✅ AI: Reply Saved to DB with ID:",
                savedMessage._id,
              );

              await savedMessage.populate(
                "senderId",
                "name email profilePicture",
              );

              // Frontend కి పంపడం
              setTimeout(() => {
                io.to(data.roomId).emit("receive_message", savedMessage);
                console.log("📨 AI: Reply sent to Frontend");
              }, 2000);
            } catch (aiError) {
              // 🔴 ఇక్కడ ఎర్రర్ వస్తే మనకు తెలుస్తుంది
              console.error("❌ AI SAVE ERROR:", aiError.message);
              console.error("Full Error:", aiError);
            }
          }
        }
      } catch (err) {
        console.error("❌ Socket Message Error:", err.message);
        socket.emit("message_error", { error: "Message failed to save" });
      }
    });
    // 👆👆👆 AI LOGIC ENDS HERE 👆👆👆

    // ================== TYPING ==================
    socket.on("typing", (roomId) => {
      // roomId might be object { roomId: '...' } from frontend fix
      const room = typeof roomId === "object" ? roomId.roomId : roomId;
      const key = `${room}_${socket.userId}`;

      if (typingUsers.has(key)) clearTimeout(typingUsers.get(key));

      const timeout = setTimeout(() => {
        typingUsers.delete(key);
        socket.to(room).emit("hide_typing", {
          userId: socket.userId,
          roomId: room,
        });
      }, 3000);

      typingUsers.set(key, timeout);

      socket.to(room).emit("display_typing", {
        userId: socket.userId,
        roomId: room,
      });
    });

    socket.on("stop_typing", (roomId) => {
      const room = typeof roomId === "object" ? roomId.roomId : roomId;
      const key = `${room}_${socket.userId}`;

      if (typingUsers.has(key)) {
        clearTimeout(typingUsers.get(key));
        typingUsers.delete(key);
      }
      socket.to(room).emit("hide_typing", {
        userId: socket.userId,
        roomId: room,
      });
    });

    // ================== READ RECEIPTS ==================
    socket.on("mark_read", async ({ roomId, userId }) => {
      try {
        await Message.updateMany(
          { roomId, receiverId: socket.userId, isRead: false },
          { $set: { isRead: true, readAt: new Date() } },
        );
        io.to(roomId).emit("messages_marked_read", { roomId });
      } catch (err) {
        console.error("Error marking read:", err);
      }
    });

    // ================== DISCONNECT ==================
    socket.on("disconnect", () => {
      console.log(`❌ Disconnected ${socket.userId}`);

      const userEntry = onlineUsers.get(socket.userId);

      if (userEntry && userEntry.sockets) {
        userEntry.sockets.delete(socket.id);

        if (userEntry.sockets.size === 0) {
          onlineUsers.delete(socket.userId);
          io.emit("user_status_update", {
            userId: socket.userId,
            isOnline: false,
            timestamp: new Date(),
          });
        }
      }

      userSockets.delete(socket.userId);
      adminSockets.delete(socket.id);

      for (const [key, t] of typingUsers.entries()) {
        if (key.includes(socket.userId)) {
          clearTimeout(t);
          typingUsers.delete(key);
        }
      }
    });
  }); // ✅ Added missing closing brace for io.on('connection')

  console.log("🚀 Socket.io fully initialized");
  return io;
}; // ✅ Added missing closing brace for initializeSocket

// ================== EXPORTED HELPERS ==================

export const getIO = () => {
  if (!io) throw new Error("Socket not initialized");
  return io;
};

export const emitToUser = (userId, event, data) => {
  io?.to(`user:${userId}`).emit(event, data);
};

export const emitToAdmins = (event, data) => {
  io?.to("admins").emit(event, data);
};

export const isUserOnline = (userId) => {
  return onlineUsers.has(userId) && onlineUsers.get(userId).sockets.size > 0;
};
