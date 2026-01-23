import { Server } from "socket.io";
import { verifyAccessToken } from "../utils/jwt.js";
import Admin from "../models/Admin.js";
import User from "../models/User.js";
import Message from "../models/Message.js";

let io;

// ================== STORES ==================
const userSockets = new Map(); // userId -> socketId
const adminSockets = new Set(); // admin socketIds
const onlineUsers = new Map(); // userId -> { socketId, role }
const typingUsers = new Map(); // roomId_userId -> timeout

// ================== INIT ==================
export const initializeSocket = (server) => {
  io = new Server(server, {
    cors: {
      origin: [
        "http://localhost:3000",
        "http://localhost:3001",
        process.env.FRONTEND_URL,
      ].filter(Boolean),
      credentials: true,
    },
    pingTimeout: 60000,
    pingInterval: 25000,
  });

  // ================== AUTH MIDDLEWARE ==================
  io.use(async (socket, next) => {
    console.log("🔒 Socket Auth Attempt..."); // 1. ఈ లాగ్ వస్తుందో చూడండి

    try {
      const token =
        socket.handshake.auth.token ||
        socket.handshake.headers.authorization?.split(" ")[1];

      if (!token) {
        console.error("❌ Socket Auth Failed: No Token Provided");
        return next(new Error("No token provided"));
      }

      // Verify Token
      const decoded = verifyAccessToken(token);
      console.log("🔑 Token Decoded for User:", decoded.id); // 2. ఈ లాగ్ వస్తుందో చూడండి

      socket.userId = decoded.id;
      socket.userRole = decoded.role;

      if (decoded.role === "admin" || decoded.role === "superadmin") {
        const admin = await Admin.findById(decoded.id);
        if (!admin || !admin.isActive) {
          console.error("❌ Socket Auth Failed: Admin Inactive/Not Found");
          return next(new Error("Admin inactive"));
        }
        socket.userType = "admin";
      } else {
        const user = await User.findById(decoded.id);
        if (!user || !user.isActive) {
          console.error("❌ Socket Auth Failed: User Inactive/Not Found");
          return next(new Error("User inactive"));
        }
        socket.userType = "customer";
      }

      console.log("✅ Socket Auth Success. Proceeding to Connection.");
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
    onlineUsers.set(socket.userId, {
      socketId: socket.id,
      role: socket.userRole,
      connectedAt: new Date(),
    });

    if (socket.userType === "admin") {
      adminSockets.add(socket.id);
      socket.join("admins");
    } else {
      userSockets.set(socket.userId, socket.id);
      socket.join(`user:${socket.userId}`);
    }

    // ---------- STATUS EVENTS ----------
    io.emit("user_status", {
      userId: socket.userId,
      status: "online",
      timestamp: new Date(),
    });

    socket.emit("connected", {
      userId: socket.userId,
      role: socket.userRole,
      message: "Connected successfully",
    });

    socket.emit("online_users", {
      users: Array.from(onlineUsers.keys()),
    });

    // ================== ORDER ROOMS ==================
    socket.on("join_order_room", (orderId) => {
      socket.join(`order:${orderId}`);
    });

    socket.on("leave_order_room", (orderId) => {
      socket.leave(`order:${orderId}`);
    });

    // ================== CHAT ==================

    socket.on("join_room", async ({ roomId }) => {
      socket.join(roomId);

      // Update delivered status for messages sent to this user
      await Message.updateMany(
        { roomId, receiverId: socket.userId, isDelivered: false },
        { $set: { isDelivered: true } },
      );

      socket.to(roomId).emit("user_joined", {
        userId: socket.userId,
        roomId,
      });
    });

    socket.on("leave_room", ({ roomId }) => {
      socket.leave(roomId);
      socket.to(roomId).emit("user_left", {
        userId: socket.userId,
        roomId,
      });
    });

    // ---------- SEND MESSAGE ----------
    socket.on("send_message", async (data) => {
      console.log("📥 Socket received message:", data);

      try {
        const message = new Message({
          senderId: socket.userId,
          senderModel: socket.userType === "admin" ? "Admin" : "User",
          receiverId: data.receiverId,
          receiverModel: data.receiverModel,
          text: data.text || "",
          messageType: data.messageType || "text",
          fileUrl: data.fileUrl || null,
          fileName: data.fileName || null,
          fileSize: data.fileSize || null,
          roomId: data.roomId, // String ID (e.g., "AdminID_UserID")
          isDelivered: onlineUsers.has(data.receiverId),
        });

        await message.save();

        // Populate sender info for the frontend
        await message.populate("senderId", "name email profilePicture");

        console.log("✅ Message saved to DB:", message._id);

        // Emit to room (Receiver gets it here)
        io.to(data.roomId).emit("new_message", {
          message,
          roomId: data.roomId,
        });

        // Acknowledge to Sender (Success)
        socket.emit("message_sent", {
          tempId: data.tempId,
          messageId: message._id,
        });
      } catch (err) {
        // 🔥 ERROR LOGGING ADDED HERE 🔥
        console.error("❌ Socket Message Error:", err.message);
        console.error("Full Error:", err);

        socket.emit("message_error", {
          tempId: data.tempId,
          error: "Message failed to save",
        });
      }
    });

    // ---------- TYPING ----------
    socket.on("typing", ({ roomId }) => {
      const key = `${roomId}_${socket.userId}`;

      if (typingUsers.has(key)) {
        clearTimeout(typingUsers.get(key));
      }

      const timeout = setTimeout(() => {
        typingUsers.delete(key);
        socket.to(roomId).emit("stop_typing", {
          userId: socket.userId,
          roomId,
        });
      }, 3000);

      typingUsers.set(key, timeout);

      socket.to(roomId).emit("typing", {
        userId: socket.userId,
        roomId,
      });
    });

    socket.on("stop_typing", ({ roomId }) => {
      const key = `${roomId}_${socket.userId}`;
      if (typingUsers.has(key)) {
        clearTimeout(typingUsers.get(key));
        typingUsers.delete(key);
      }
      socket.to(roomId).emit("stop_typing", {
        userId: socket.userId,
        roomId,
      });
    });

    // ---------- READ ----------
    socket.on("mark_read", async ({ messageId, roomId }) => {
      try {
        const message = await Message.findById(messageId);
        if (message && message.receiverId.toString() === socket.userId) {
          await message.markAsRead();
          io.to(roomId).emit("message_read", {
            messageId,
            roomId,
          });
        }
      } catch (err) {
        console.error("Error marking read:", err);
      }
    });

    socket.on("mark_room_read", async ({ roomId }) => {
      await Message.markRoomAsRead(roomId, socket.userId);
      socket.to(roomId).emit("room_read", {
        userId: socket.userId,
        roomId,
      });
    });

    // ================== DISCONNECT ==================
    socket.on("disconnect", () => {
      console.log(`❌ Disconnected ${socket.userId}`);

      onlineUsers.delete(socket.userId);
      userSockets.delete(socket.userId);
      adminSockets.delete(socket.id);

      io.emit("user_status", {
        userId: socket.userId,
        status: "offline",
        timestamp: new Date(),
      });

      for (const [key, t] of typingUsers.entries()) {
        if (key.includes(socket.userId)) {
          clearTimeout(t);
          typingUsers.delete(key);
        }
      }
    });
  });

  console.log("🚀 Socket.io fully initialized");
  return io;
};

// ================== HELPERS ==================
export const getIO = () => {
  if (!io) throw new Error("Socket not initialized");
  return io;
};

export const emitToUser = (userId, event, data) => {
  io?.to(`user:${userId}`).emit(event, { ...data, timestamp: new Date() });
};

export const emitToAdmins = (event, data) => {
  io?.to("admins").emit(event, { ...data, timestamp: new Date() });
};

export const emitToOrderRoom = (orderId, event, data) => {
  io?.to(`order:${orderId}`).emit(event, { ...data, timestamp: new Date() });
};

export const isUserOnline = (userId) => onlineUsers.has(userId);
