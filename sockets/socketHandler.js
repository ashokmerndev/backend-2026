import { Server } from "socket.io";
import { verifyAccessToken } from "../utils/jwt.js";
import Admin from "../models/Admin.js";
import User from "../models/User.js";
import Message from "../models/Message.js";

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
    socket.on("send_message", async (data) => {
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
      } catch (err) {
        console.error("❌ Socket Message Error:", err.message);
        socket.emit("message_error", { error: "Message failed to save" });
      }
    });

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
