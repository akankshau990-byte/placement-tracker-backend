const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const http = require("http");
const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
require("dotenv").config();

const authRoutes = require("./routes/authRoutes");
const applicationRoutes = require("./routes/applicationRoutes");
const jobRoutes = require("./routes/jobRoutes");
const questionRoutes = require("./routes/questionRoutes");

const User = require("./models/User");
const Application = require("./models/Application");
const CommunityMessage = require("./models/CommunityMessage");
const { startReminderCron } = require("./utils/reminderCron");

const app = express();
const server = http.createServer(app);

// Middleware
app.use(cors());
app.use(express.json());

// API Routes
app.use("/api/auth", authRoutes);
app.use("/api/applications", applicationRoutes);
app.use("/api/jobs", jobRoutes);
app.use("/api/questions", questionRoutes);

// One-Click Guest Demo Login for Recruiters
app.post("/api/auth/demo-login", async (req, res) => {
  try {
    const demoEmail = "recruiter.demo@placementtracker.dev";
    let demoUser = await User.findOne({ email: demoEmail });

    if (!demoUser) {
      demoUser = await User.create({
        name: "Recruiter Guest",
        email: demoEmail,
        password: "DemoPassword@123",
      });
    }

    // Check both 'user' and 'userId' fields to match your Application schema
    const existingCount = await Application.countDocuments({
      $or: [{ user: demoUser._id }, { userId: demoUser._id }],
    });

    if (existingCount === 0) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);

      const inThreeDays = new Date();
      inThreeDays.setDate(inThreeDays.getDate() + 3);

      const tenDaysAgo = new Date();
      tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);

      await Application.insertMany([
        {
          user: demoUser._id,
          userId: demoUser._id,
          companyName: "Google",
          role: "Software Engineer Intern",
          status: "Interviewing",
          appliedDate: tenDaysAgo,
          interviewDate: tomorrow,
          notes:
            "Round 1 Technical (Graphs & Sliding Window) scheduled. Package: 1.2L/month stipend.",
        },
        {
          user: demoUser._id,
          userId: demoUser._id,
          companyName: "Razorpay",
          role: "Full Stack Developer Intern",
          status: "Interviewing",
          appliedDate: tenDaysAgo,
          interviewDate: inThreeDays,
          notes: "MERN stack machine coding round + API design discussion.",
        },
        {
          user: demoUser._id,
          userId: demoUser._id,
          companyName: "Atlassian",
          role: "Frontend Engineer Intern",
          status: "Applied",
          appliedDate: tenDaysAgo,
          notes: "Applied via referral. Follow-up due on portal.",
        },
        {
          user: demoUser._id,
          userId: demoUser._id,
          companyName: "TCS",
          role: "System Engineer (Digital)",
          status: "Selected",
          appliedDate: tenDaysAgo,
          notes: "Offer letter received! 7 LPA CTC.",
        },
      ]);
    }

    const token = jwt.sign(
      { id: demoUser._id, name: demoUser.name, email: demoUser.email },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.status(200).json({
      token,
      user: { id: demoUser._id, name: demoUser.name, email: demoUser.email },
    });
  } catch (error) {
    console.error("Demo login error:", error.message);
    res.status(500).json({ message: "Failed to start guest demo" });
  }
});

// Health Check Route
app.get("/", (req, res) => {
  res.send("Placement Tracker Backend API is running!");
});

// Helper: Extract real user name & ID from JWT token
const getUserFromToken = async (token) => {
  try {
    if (!token) return null;
    const cleanToken = token.replace("Bearer ", "").trim();
    const decoded = jwt.verify(cleanToken, process.env.JWT_SECRET);
    const uid = decoded.id || decoded._id || decoded.userId || decoded.user?.id;
    if (!uid) return null;

    const user = await User.findById(uid).lean();
    if (!user) return { id: String(uid), name: "Student" };

    const realName =
      (user.name && user.name.trim()) ||
      (user.username && user.username.trim()) ||
      (user.fullName && user.fullName.trim()) ||
      (user.email ? user.email.split("@")[0] : "Student");

    return {
      id: String(user._id),
      name: realName,
    };
  } catch (err) {
    console.error("getUserFromToken error:", err.message);
    return null;
  }
};

// Get current logged-in user's real name & ID for Community Hub
app.get("/api/community-user/me", async (req, res) => {
  const userInfo = await getUserFromToken(req.headers.authorization);
  if (!userInfo) {
    return res.status(401).json({ message: "Invalid token" });
  }
  res.status(200).json(userInfo);
});

// REST API to fetch last 50 messages of a domain room
app.get("/api/community/:room", async (req, res) => {
  try {
    const messages = await CommunityMessage.find({ room: req.params.room })
      .sort({ createdAt: 1 })
      .limit(50);
    res.status(200).json(messages);
  } catch (error) {
    res.status(500).json({ message: "Failed to fetch room messages" });
  }
});

// Real-Time Socket.io Setup
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

io.on("connection", (socket) => {
  socket.on("join_room", (room) => {
    socket.join(room);
  });

  socket.on("send_message", async (data) => {
    try {
      const { room, token, text } = data;
      if (!room || !text || !text.trim()) return;

      const userInfo = await getUserFromToken(token);

      const savedMsg = await CommunityMessage.create({
        room,
        senderName: userInfo?.name || "Student",
        senderId: userInfo?.id || "",
        text: text.trim(),
      });

      io.to(room).emit("receive_message", savedMsg);
    } catch (error) {
      console.error("Socket send_message error:", error.message);
    }
  });

  socket.on("delete_message", async (data) => {
    try {
      const { messageId, room, token } = data;
      if (!messageId || !room) return;

      const userInfo = await getUserFromToken(token);
      if (!userInfo) return;

      const msg = await CommunityMessage.findById(messageId);
      if (msg && String(msg.senderId) === String(userInfo.id)) {
        await CommunityMessage.findByIdAndDelete(messageId);
        io.to(room).emit("message_deleted", messageId);
      }
    } catch (error) {
      console.error("Socket delete_message error:", error.message);
    }
  });
});

// MongoDB Connection & Server Start
const PORT = process.env.PORT || 10000;

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => {
    console.log("MongoDB Atlas Connected Successfully!");
    startReminderCron();
    server.listen(PORT, () => {
      console.log(`Server started and listening on port : ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("MongoDB connection error:", err.message);
  });