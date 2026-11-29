const User = require("../models/User");
const { genSalt, hash, compare } = require("bcryptjs");
const { sign } = require("jsonwebtoken");
const { Resend } = require("resend");

// Resend API Transporter Configuration
const resend = new Resend(process.env.RESEND_API_KEY || "re_123456789_dummy_key");

// In-memory OTP store for email verification during registration
const pendingRegistrations = new Map();

// 1A. SEND REGISTRATION OTP
const sendRegisterOtp = async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !name.trim() || !email || !password) {
      return res.status(400).json({ message: "Please fill all fields first" });
    }

    if (/\s/.test(password) || password.trim().length < 8) {
      return res.status(400).json({
        message: "Password must be at least 8 characters long without spaces",
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const existingUser = await User.findOne({ email: cleanEmail });
    if (existingUser) {
      return res.status(400).json({ message: "User already exists with this email" });
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    pendingRegistrations.set(cleanEmail, {
      otp,
      expiresAt: Date.now() + 10 * 60 * 1000, // 10 minutes
    });

    try {
      await resend.emails.send({
        from: "Placement Tracker <onboarding@resend.dev>",
        to: cleanEmail,
        subject: "Verify Your Email - Placement Tracker",
        html: `
          <div style="font-family: Arial, sans-serif; padding: 20px; color: #333;">
            <h2 style="color: #0d6efd;">Placement Tracker Email Verification</h2>
            <p>Hi <strong>${name.trim()}</strong>,</p>
            <p>Your 6-digit verification OTP is:</p>
            <h1 style="color: #0d6efd; letter-spacing: 5px; background: #f4f4f4; padding: 10px 16px; display: inline-block; border-radius: 6px;">${otp}</h1>
            <p>This OTP is valid for 10 minutes. Once verified, you will receive automated interview reminders on this email.</p>
          </div>
        `,
      });
    } catch (mailErr) {
      console.log("Resend Registration Mail Skipped/Failed:", mailErr.message);
    }

    res.status(200).json({
      message: `Verification OTP sent to ${cleanEmail}! (OTP: ${otp})`,
    });
  } catch (error) {
    console.error("Send Register OTP Error:", error);
    res.status(500).json({ message: "Server error sending verification OTP" });
  }
};

// 1B. REGISTER USER (WITH STRICT EMAIL OTP VERIFICATION)
const registerUser = async (req, res) => {
  try {
    const { name, email, password, otp } = req.body;
    if (!name || !name.trim() || !email || !password || !otp) {
      return res.status(400).json({ message: "Please fill all fields including OTP" });
    }

    if (/\s/.test(password) || password.trim().length < 8) {
      return res.status(400).json({
        message: "Password must be at least 8 characters long without spaces",
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const record = pendingRegistrations.get(cleanEmail);

    if (!record || record.otp !== String(otp).trim() || record.expiresAt < Date.now()) {
      return res.status(400).json({
        message: "Invalid or expired OTP! Please request a new OTP.",
      });
    }

    const existingUser = await User.findOne({ email: cleanEmail });
    if (existingUser) {
      return res.status(400).json({ message: "User already exists" });
    }

    const salt = await genSalt(10);
    const hashedPassword = await hash(password, salt);

    const user = await User.create({
      name: name.trim(),
      email: cleanEmail,
      password: hashedPassword,
    });

    pendingRegistrations.delete(cleanEmail);

    res.status(201).json({ message: "Email verified & User registered successfully!", user });
  } catch (error) {
    res.status(500).json({ message: "Server error during registration" });
  }
};

// 2. LOGIN USER
const loginUser = async (req, res) => {
  try {
    const { email, password } = req.body;
    const cleanEmail = email ? email.trim().toLowerCase() : "";

    const user = await User.findOne({ email: cleanEmail });
    if (!user) {
      return res.status(400).json({ message: "Invalid credentials" });
    }

    const isMatch = await compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: "Invalid credentials" });
    }

    const token = sign(
      { userId: user._id },
      process.env.JWT_SECRET || "secretkey",
      { expiresIn: "7d" }
    );

    res.status(200).json({ message: "Login successful", token, user });
  } catch (error) {
    res.status(500).json({ message: "Server error during login" });
  }
};

// 3. GET PROFILE
const getProfile = async (req, res) => {
  try {
    const userId = req.user?.userId || req.user?._id || req.user?.id;
    const user = await User.findById(userId).select("-password");
    if (!user) return res.status(404).json({ message: "User not found" });
    res.status(200).json(user);
  } catch (error) {
    res.status(500).json({ message: "Server error fetching profile" });
  }
};

// 4. UPDATE PASSWORD
const updatePassword = async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;
    const userId = req.user?.userId || req.user?._id || req.user?.id;

    if (!newPassword || /\s/.test(newPassword) || newPassword.trim().length < 8) {
      return res.status(400).json({
        message: "New password must be at least 8 characters long without spaces",
      });
    }

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    const isMatch = await compare(oldPassword, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: "Incorrect current password" });
    }

    const salt = await genSalt(10);
    user.password = await hash(newPassword, salt);
    await user.save();

    res.status(200).json({ message: "Password updated successfully!" });
  } catch (error) {
    res.status(500).json({ message: "Server error updating password" });
  }
};

// 5. UPDATE AVATAR
const updateAvatar = async (req, res) => {
  try {
    const { avatar } = req.body;
    const userId = req.user?.userId || req.user?._id || req.user?.id;

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    user.avatar = avatar;
    await user.save();

    res.status(200).json({ message: "Profile picture updated successfully!", user });
  } catch (error) {
    res.status(500).json({ message: "Server error updating profile picture" });
  }
};

// 6. FORGOT PASSWORD (EMAIL DELIVERY + POPUP TESTING OTP)
const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ message: "Email is required" });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: cleanEmail });

    if (!user) {
      return res
        .status(404)
        .json({ message: "Is email se koi account nahi mila!" });
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    user.resetPasswordOTP = otp;
    user.resetPasswordExpires = Date.now() + 10 * 60 * 1000;
    await user.save();

    try {
      await resend.emails.send({
        from: "Placement Tracker <onboarding@resend.dev>",
        to: user.email,
        subject: "Password Reset OTP - Placement Tracker",
        html: `
          <div style="font-family: Arial, sans-serif; padding: 20px; color: #333;">
            <h2 style="color: #007bff;">Placement Tracker</h2>
            <p>Aapka Password Reset OTP hai:</p>
            <h1 style="color: #007bff; letter-spacing: 5px; background: #f4f4f4; padding: 10px; display: inline-block;">${otp}</h1>
            <p>Ye OTP agle 10 minutes ke liye valid hai.</p>
          </div>
        `,
      });
    } catch (mailErr) {
      console.log("Resend Mail Sending Skipped/Failed:", mailErr.message);
    }

    res.status(200).json({
      message: `OTP sent! (Your OTP: ${otp})`,
    });
  } catch (error) {
    console.error("Forgot Password Error:", error);
    res.status(500).json({ message: "Server error generating OTP" });
  }
};

// 7. RESET PASSWORD (STRICT OTP & EXPIRY VERIFICATION)
const resetPassword = async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      return res.status(400).json({ message: "All fields are required!" });
    }

    if (/\s/.test(newPassword) || newPassword.trim().length < 8) {
      return res.status(400).json({
        message: "New password must be at least 8 characters long without spaces",
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.toString().trim();

    const user = await User.findOne({
      email: cleanEmail,
      resetPasswordOTP: cleanOtp,
      resetPasswordExpires: { $gt: Date.now() },
    });

    if (!user) {
      return res
        .status(400)
        .json({ message: "Invalid or Expired OTP! OTP send again" });
    }

    const salt = await genSalt(10);
    user.password = await hash(newPassword, salt);

    user.resetPasswordOTP = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();

    res
      .status(200)
      .json({ message: "Password reset successful! Login now" });
  } catch (error) {
    console.error("Reset Password Error:", error);
    res.status(500).json({ message: "Server error resetting password" });
  }
};

module.exports = {
  sendRegisterOtp,
  registerUser,
  loginUser,
  getProfile,
  updatePassword,
  updateAvatar,
  forgotPassword,
  resetPassword,
};