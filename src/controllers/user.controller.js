import bcrypt from "bcryptjs";
import User from "../models/User.js";
import BalanceMovement from "../models/BalanceMovement.js";

function sanitizeUser(user) {
  if (!user) return user;
  return {
    _id: user._id,
    username: user.username,
    name: user.name,
    role: user.role,
    phone: user.phone,
    avatarSeed: user.avatarSeed || user.username || "",
    balance: user.balance,
    active: user.active,
    createdAt: user.createdAt,
  };
}

export const createUser = async (req, res) => {
  try {
    const { username, password, role, phone, name, avatarSeed } = req.body;

    if (!username || !password || !phone) {
      return res.status(400).json({ message: "Username, password y phone son obligatorios" });
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const user = await User.create({
      username,
      password: hashedPassword,
      name: name || "",
      role: role === "admin" ? "admin" : "user",
      phone,
      avatarSeed: typeof avatarSeed === "string" && avatarSeed.trim() ? avatarSeed.trim() : username,
    });

    res.status(201).json(sanitizeUser(user));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getAllUsers = async (req, res) => {
  try {
    const users = await User.find().select("-password");
    const missing = users.filter((u) => !u.avatarSeed || !String(u.avatarSeed).trim());
    if (missing.length > 0) {
      await Promise.all(
        missing.map((u) =>
          User.updateOne(
            { _id: u._id, $or: [{ avatarSeed: { $exists: false } }, { avatarSeed: null }, { avatarSeed: "" }] },
            { $set: { avatarSeed: u.username || "" } }
          )
        )
      );
      missing.forEach((u) => { u.avatarSeed = u.username || ""; });
    }
    res.json(users);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getUserById = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select("-password");
    if (!user) return res.sendStatus(404);
    if (!user.avatarSeed || !String(user.avatarSeed).trim()) {
      user.avatarSeed = user.username || "";
      await User.updateOne(
        { _id: user._id, $or: [{ avatarSeed: { $exists: false } }, { avatarSeed: null }, { avatarSeed: "" }] },
        { $set: { avatarSeed: user.avatarSeed } }
      );
    }
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateUser = async (req, res) => {
  try {
    const { username, phone, role, name } = req.body;
    const update = {};
    if (username) update.username = username;
    if (phone) update.phone = phone;
    if (name !== undefined) update.name = name;

    if (role) {
      const isAdmin = req.user.role === "admin" || req.user.role === "boss";
      if (!isAdmin) {
        return res.status(403).json({ message: "No tienes permiso para cambiar roles" });
      }
      if (req.params.id === req.user.id) {
        return res.status(400).json({ message: "No puedes cambiar tu propio rol" });
      }
      const target = await User.findById(req.params.id);
      if (target && target.role === "boss") {
        return res.status(403).json({ message: "No se puede cambiar el rol de un boss" });
      }
      if (["user", "admin"].includes(role)) update.role = role;
    }

    const user = await User.findByIdAndUpdate(req.params.id, update, { returnDocument: 'after' }).select("-password");
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateOwnProfile = async (req, res) => {
  try {
    const { name, phone, currentPassword, newPassword, avatarSeed } = req.body;
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: "Usuario no encontrado" });

    if (newPassword) {
      if (!currentPassword) {
        return res.status(400).json({ message: "Debes ingresar tu contrasena actual" });
      }
      const ok = await bcrypt.compare(currentPassword, user.password);
      if (!ok) {
        return res.status(401).json({ message: "Contrasena actual incorrecta" });
      }
      user.password = await bcrypt.hash(newPassword, 12);
    }

    if (name !== undefined) user.name = name;
    if (phone) user.phone = phone;
    if (avatarSeed !== undefined) {
      const nextSeed = typeof avatarSeed === "string" ? avatarSeed.trim() : "";
      user.avatarSeed = nextSeed || user.username || "";
    }

    await user.save();

    res.json({
      _id: user._id,
      username: user.username,
      name: user.name,
      role: user.role,
      phone: user.phone,
      avatarSeed: user.avatarSeed || user.username || "",
      balance: user.balance,
      active: user.active,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const adminUpdateUser = async (req, res) => {
  try {
    const { name, phone, password, avatarSeed } = req.body;
    const update = {};
    if (name !== undefined) update.name = name;
    if (phone) update.phone = phone;
    if (avatarSeed !== undefined) {
      // will be normalized after loading/after update; keep explicit intent
      update.avatarSeed = typeof avatarSeed === "string" ? avatarSeed.trim() : "";
    }

    let user;
    if (password) {
      user = await User.findById(req.params.id);
      if (!user) return res.status(404).json({ message: "Usuario no encontrado" });
      if (name !== undefined) user.name = name;
      if (phone) user.phone = phone;
      if (avatarSeed !== undefined) user.avatarSeed = typeof avatarSeed === "string" ? avatarSeed.trim() : "";
      user.password = await bcrypt.hash(password, 12);
      await user.save();
      user = user.toObject();
      delete user.password;
    } else {
      user = await User.findByIdAndUpdate(req.params.id, update, { returnDocument: 'after', runValidators: true }).select("-password");
    }

    if (user && (!user.avatarSeed || !String(user.avatarSeed).trim())) {
      const seed = user.username || "";
      await User.updateOne({ _id: user._id }, { $set: { avatarSeed: seed } });
      user.avatarSeed = seed;
    }

    res.json(user);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const deactivateUser = async (req, res) => {
  try {
    await User.findByIdAndUpdate(req.params.id, { active: false });
    res.sendStatus(204);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const activateUser = async (req, res) => {
  try {
    await User.findByIdAndUpdate(req.params.id, { active: true });
    res.sendStatus(204);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const hardDeleteUser = async (req, res) => {
  try {
    await User.findByIdAndDelete(req.params.id);
    res.sendStatus(204);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateBalance = async (req, res) => {
  try {
    const { amount, operation } = req.body;

    if (typeof amount !== "number" || amount <= 0) {
      return res.status(400).json({ message: "El monto debe ser un numero positivo" });
    }

    if (!["add", "subtract"].includes(operation)) {
      return res.status(400).json({ message: "Operacion invalida. Usa 'add' o 'subtract'" });
    }

    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "Usuario no encontrado" });

    if (operation === "subtract" && user.balance < amount) {
      return res.status(400).json({ message: "Saldo insuficiente. Saldo actual: $" + user.balance });
    }

    const previousBalance = user.balance;
    user.balance = operation === "add" ? user.balance + amount : user.balance - amount;
    await user.save();

    await BalanceMovement.create({
      user: user._id,
      admin: req.user?.id || null,
      previousBalance,
      amount: operation === "add" ? amount : -amount,
      newBalance: user.balance,
      type: operation,
      description: `${operation === "add" ? "Carga" : "Descuento"} manual de saldo por administrador`,
    });

    res.json({ balance: user.balance, message: `Saldo actualizado: $${user.balance}` });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateUserRole = async (req, res) => {
  try {
    const { role } = req.body;

    if (req.user.role !== "boss") {
      return res.status(403).json({ message: "Solo el boss puede cambiar roles de administrador" });
    }

    if (!["user", "admin", "boss"].includes(role)) {
      return res.status(400).json({ message: "Rol invalido. Usa 'user', 'admin' o 'boss'" });
    }

    if (req.params.id === req.user.id) {
      return res.status(400).json({ message: "No puedes cambiar tu propio rol" });
    }

    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "Usuario no encontrado" });

    user.role = role;
    await user.save();

    res.json({
      _id: user._id,
      username: user.username,
      name: user.name,
      role: user.role,
      phone: user.phone,
      avatarSeed: user.avatarSeed || user.username || "",
      balance: user.balance,
      active: user.active,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
