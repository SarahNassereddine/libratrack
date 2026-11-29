// Creates the schema of the single monolithic database and inserts demo data.
const bcrypt = require('bcryptjs');
const db = require('./db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  full_name     VARCHAR(120) NOT NULL,
  email         VARCHAR(160) NOT NULL UNIQUE,
  password_hash VARCHAR(100) NOT NULL,
  role          VARCHAR(20)  NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS books (
  id               SERIAL PRIMARY KEY,
  isbn             VARCHAR(20)  NOT NULL UNIQUE,
  title            VARCHAR(200) NOT NULL,
  author           VARCHAR(160) NOT NULL,
  category         VARCHAR(60)  NOT NULL,
  published_year   INT,
  description      TEXT,
  total_copies     INT NOT NULL CHECK (total_copies >= 0),
  available_copies INT NOT NULL CHECK (available_copies >= 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (available_copies <= total_copies)
);

CREATE TABLE IF NOT EXISTS loans (
  id          SERIAL PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id     INT NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
  borrowed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  due_at      TIMESTAMPTZ NOT NULL,
  returned_at TIMESTAMPTZ,
  fine        NUMERIC(8,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS reviews (
  id         SERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id    INT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  rating     INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, book_id)
);
`;

const BOOKS = [
  ['9780262033848', 'Introduction to Algorithms', 'Thomas H. Cormen', 'Computer Science', 2009, 'The classic reference on algorithms and data structures used in university courses worldwide.', 4],
  ['9780132350884', 'Clean Code', 'Robert C. Martin', 'Software Engineering', 2008, 'A handbook of agile software craftsmanship: writing readable, maintainable code.', 3],
  ['9781449373320', 'Designing Data-Intensive Applications', 'Martin Kleppmann', 'Databases', 2017, 'The big ideas behind reliable, scalable and maintainable data systems.', 2],
  ['9781492034025', 'Building Microservices', 'Sam Newman', 'Software Architecture', 2021, 'Designing fine-grained systems: decomposition, communication, deployment and testing.', 3],
  ['9781617294549', 'Microservices Patterns', 'Chris Richardson', 'Software Architecture', 2018, 'Patterns such as database-per-service, saga and API gateway, with examples.', 2],
  ['9781098116248', 'Kubernetes: Up and Running', 'Brendan Burns', 'Cloud Computing', 2022, 'Dive into the future of infrastructure with container orchestration.', 2],
  ['9781492036731', 'Cloud Native Patterns', 'Cornelia Davis', 'Cloud Computing', 2019, 'Designing change-tolerant software for the cloud.', 1],
  ['9780131103627', 'The C Programming Language', 'Brian W. Kernighan', 'Computer Science', 1988, 'The definitive introduction to C by its creators.', 2],
  ['9780201633610', 'Design Patterns', 'Erich Gamma', 'Software Engineering', 1994, 'Elements of reusable object-oriented software (the Gang of Four book).', 2],
  ['9781593279288', 'Python Crash Course', 'Eric Matthes', 'Programming', 2019, 'A hands-on, project-based introduction to programming in Python.', 5],
  ['9781491950357', 'Building Secure and Reliable Systems', 'Heather Adkins', 'Security', 2020, 'Best practices for designing, implementing and maintaining systems at scale.', 1],
  ['9780135957059', 'The Pragmatic Programmer', 'David Thomas', 'Software Engineering', 2019, 'Your journey to mastery, 20th anniversary edition.', 3],
];

async function migrate() {
  await db.query(SCHEMA);

  const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM users');
  if (rows[0].n === 0) {
    const adminHash = await bcrypt.hash('Admin@123', 10);
    const memberHash = await bcrypt.hash('Student@123', 10);
    await db.query(
      `INSERT INTO users (full_name, email, password_hash, role) VALUES
       ('Library Administrator', 'admin@libratrack.edu', $1, 'admin'),
       ('Sara Haddad', 'student@libratrack.edu', $2, 'member')`,
      [adminHash, memberHash]
    );
    for (const b of BOOKS) {
      await db.query(
        `INSERT INTO books (isbn, title, author, category, published_year, description, total_copies, available_copies)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
        b
      );
    }
    // Some circulation history so the dashboard, fines and reviews are not empty
    await db.query(`UPDATE books SET available_copies = available_copies - 1 WHERE isbn = '9780132350884'`);
    await db.query(`
      INSERT INTO loans (user_id, book_id, borrowed_at, due_at, returned_at, fine)
      SELECT 2, id, NOW() - INTERVAL '20 days', NOW() - INTERVAL '6 days', NULL, 0 FROM books WHERE isbn = '9780132350884'
      UNION ALL
      SELECT 2, id, NOW() - INTERVAL '40 days', NOW() - INTERVAL '26 days', NOW() - INTERVAL '22 days', 2.00 FROM books WHERE isbn = '9780201633610'`);
    await db.query(`
      INSERT INTO reviews (user_id, book_id, rating, comment)
      SELECT 2, id, 4, 'Dense but essential. The Observer and Strategy chapters helped me in my OOP course.' FROM books WHERE isbn = '9780201633610'`);
    console.log('Seeded demo users, books, loans and reviews');
  }
  console.log('Database schema is up to date');
}

module.exports = migrate;

if (require.main === module) {
  migrate().then(() => db.pool.end()).catch((e) => { console.error(e); process.exit(1); });
}
