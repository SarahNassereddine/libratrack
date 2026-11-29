// Business rules of the library, shared by every module.
module.exports = {
  LOAN_DAYS: 14,          // a book is lent for two weeks
  MAX_ACTIVE_LOANS: 3,    // a member can hold at most 3 books at once
  FINE_PER_DAY: 0.5,      // late fee in USD per overdue day
  PAGE_SIZE: 8,

  // Fine owed for a loan (returned or still open), in USD
  computeFine(dueAt, returnedAt) {
    const end = returnedAt ? new Date(returnedAt) : new Date();
    const lateMs = end - new Date(dueAt);
    if (lateMs <= 0) return 0;
    return Math.ceil(lateMs / 86400000) * module.exports.FINE_PER_DAY;
  },
};
