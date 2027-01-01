/**
 * User model — one DueLine student account.
 *
 * Passwords are never stored directly: the auth route hashes them with bcryptjs
 * and saves only the resulting `passwordHash`. The field uses `select: false`
 * so normal queries cannot accidentally leak it to a response.
 */

const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required.'],
      trim: true,
      maxlength: [80, 'Name must be 80 characters or fewer.'],
    },
    email: {
      type: String,
      required: [true, 'Email is required.'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please enter a valid email address.'],
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    semester: {
      type: String,
      required: [true, 'Semester is required.'],
      trim: true,
      enum: {
        values: ['1', '2', '3', '4', '5', '6', '7', '8'],
        message: 'Semester must be between 1 and 8.',
      },
    },
    section: {
      type: String,
      required: [true, 'Section is required.'],
      trim: true,
      maxlength: [10, 'Section must be 10 characters or fewer.'],
    },
  },
  { timestamps: true }
);

/**
 * Shape sent to the frontend. Keep this as the single place that decides which
 * user fields are public, so the password hash can never be included.
 */
userSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id.toString(),
    name: this.name,
    email: this.email,
    semester: this.semester,
    section: this.section,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

module.exports = mongoose.model('User', userSchema);
