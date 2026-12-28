import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    username: { type: String, unique: true, required: true },
    password: { type: String, required: true },
    name: { type: String, default: "" },

    role: {
      type: String,
      enum: ["user", "admin", "boss"],
      default: "user",
    },

    active: { type: Boolean, default: true },

    phone: {
      type: String,
      required: true,
    },

    avatarSeed: {
      type: String,
      default: "",
      trim: true,
    },

    balance: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { timestamps: true },
);

userSchema.pre("validate", function () {
  if (!this.avatarSeed || !String(this.avatarSeed).trim()) {
    this.avatarSeed = this.username || "";
  } else {
    this.avatarSeed = String(this.avatarSeed).trim();
  }
});

export default mongoose.model("User", userSchema);
