import dotenv from 'dotenv';
import path from 'path';

// Load backend/.env before any route, controller, or PrismaClient module initializes
dotenv.config({ path: path.resolve(__dirname, '../.env') });
