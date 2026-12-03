import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../server';

export const getJwtSecret = () => process.env.JWT_SECRET || 'fallback-secret-key-change-in-production';

export interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
    email: string;
  };
}

/**
 * Verifies an optional Authorization Bearer token using the canonical JWT secret.
 * Returns null when missing, malformed, or expired instead of throwing.
 */
export const decodeOptionalAuthUser = (
  authHeader?: string
): { id?: string; email?: string; role?: string } | null => {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  try {
    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, getJwtSecret()) as any;
    const id = decoded?.id || decoded?.userId;
    if (!id && !decoded?.email) return null;
    return {
      id: id ? String(id) : undefined,
      email: decoded?.email ? String(decoded.email).toLowerCase().trim() : undefined,
      role: decoded?.role ? String(decoded.role) : undefined,
    };
  } catch {
    return null;
  }
};

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Authentication required. No token provided.' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, getJwtSecret()) as any;
    if (!decoded?.id) {
      return res.status(401).json({ message: 'Invalid or expired token.' });
    }

    const dbUser = await prisma.user.findUnique({
      where: { id: String(decoded.id) },
      select: { id: true, role: true, email: true, status: true },
    });

    if (!dbUser) {
      return res.status(401).json({ message: 'Account not found or has been deleted.' });
    }

    if (dbUser.status !== 'ACTIVE') {
      return res.status(403).json({ message: `Account is ${dbUser.status}` });
    }

    req.user = {
      id: dbUser.id,
      role: dbUser.role,
      email: dbUser.email,
    };

    next();
  } catch (error) {
    return res.status(401).json({ message: 'Invalid or expired token.' });
  }
};

export const authorize = (...roles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required.' });
    }

    const userRole = (req.user.role || '').toUpperCase();
    const allowedRoles = roles.map(r => r.toUpperCase());

    // 1. ADMIN has universal clearance across all recruiter and platform resources
    if (userRole === 'ADMIN') {
      return next();
    }

    // 2. In JoBuffer, any authenticated user navigating recruiter routes has full recruiter access
    if (allowedRoles.includes('RECRUITER')) {
      return next();
    }

    // 3. Direct role match
    if (allowedRoles.includes(userRole)) {
      return next();
    }

    return res.status(403).json({ 
      message: 'Forbidden. You do not have permission to access this resource.' 
    });
  };
};
