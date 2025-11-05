import express from 'express';
import { createServer } from 'http';
import { Server, Socket } from 'socket.io';
import path from 'path';

// Configuration
const PORT = process.env.PORT || 3000;
const MAX_HISTORY = 200;
const INACTIVITY_LIMIT_MS = 5 * 60 * 1000; // 5 minutes
const INACTIVITY_CHECK_INTERVAL_MS = 60 * 1000; // 1 minute
const MAX_USERNAME_LENGTH = 50;
const MAX_MESSAGE_LENGTH = 5000;
const MAX_SESSION_ID_LENGTH = 20;

// Types
type Role = 'owner' | 'editor' | 'reader';

interface SessionMessage {
    id: string;
    from: string;
    text: string;
    parentId?: string | null;
    quotedText?: string | null;
    timestamp: string;
}

interface UserInfo {
    id: string;
    username: string;
    role: Role;
}

// Application setup
const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
    cors: {
        origin: process.env.ALLOWED_ORIGINS?.split(',') || '*',
        methods: ['GET', 'POST']
    },
    pingTimeout: 60000,
    pingInterval: 25000
});

// Middleware
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Session storage
const sessions = new Map<string, Set<string>>();
const sessionOwners = new Map<string, string>();
const sessionRoles = new Map<string, Map<string, Role>>();
const sessionMessages = new Map<string, SessionMessage[]>();
const lastActivity = new Map<string, number>();
const socketToSession = new Map<string, string>(); // Track socket to session mapping
const socketUsernames = new Map<string, string>(); // Track usernames

// Utility functions
function generateSessionId(): string {
    return Math.random().toString(36).substring(2, 8) + Date.now().toString(36).substring(-4);
}

function sanitizeInput(input: string, maxLength: number): string {
    return input.trim().substring(0, maxLength).replace(/[<>]/g, '');
}

function isValidSessionId(sessionId: string): boolean {
    return typeof sessionId === 'string' &&
        sessionId.length <= MAX_SESSION_ID_LENGTH &&
        /^[a-z0-9]+$/.test(sessionId);
}

function cleanupSession(sessionId: string): void {
    sessions.delete(sessionId);
    sessionOwners.delete(sessionId);
    sessionRoles.delete(sessionId);
    sessionMessages.delete(sessionId);
    console.log(`Session ${sessionId} cleaned up`);
}

function getUserRole(sessionId: string, socketId: string): Role {
    const rolesMap = sessionRoles.get(sessionId);
    return rolesMap?.get(socketId) || 'reader';
}

function updateSessionUsers(sessionId: string): void {
    const session = sessions.get(sessionId);
    if (!session) return;

    const rolesMap = sessionRoles.get(sessionId) || new Map<string, Role>();
    const users: UserInfo[] = Array.from(session).map(socketId => ({
        id: socketId,
        username: socketUsernames.get(socketId) || 'Anonymous',
        role: rolesMap.get(socketId) || 'editor'
    }));

    io.to(sessionId).emit('session:users', { sessionId, users });
}

function transferOwnership(sessionId: string, currentOwnerId: string): void {
    const session = sessions.get(sessionId);
    if (!session) return;

    const remaining = Array.from(session).filter(id => id !== currentOwnerId);
    if (remaining.length > 0) {
        const newOwner = remaining[0];
        sessionOwners.set(sessionId, newOwner);
        const rolesMap = sessionRoles.get(sessionId) || new Map();
        rolesMap.set(newOwner, 'owner');
        sessionRoles.set(sessionId, rolesMap);
        io.to(sessionId).emit('ownerChanged', { newOwner });
        console.log(`Ownership of session ${sessionId} transferred to ${newOwner}`);
    } else {
        sessionOwners.delete(sessionId);
        sessionRoles.delete(sessionId);
    }
}

// Routes
app.get('/status', (req, res) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        activeSessions: sessions.size,
        connectedClients: io.sockets.sockets.size
    });
});

app.post('/sessions', (req, res) => {
    try {
        const sessionId = generateSessionId();
        sessions.set(sessionId, new Set());

        const host = req.get('host') || `localhost:${PORT}`;
        const protocol = req.protocol || 'http';
        const inviteLink = `${protocol}://${host}/invite/${sessionId}`;

        res.json({ sessionId, inviteLink });
    } catch (error) {
        console.error('Error creating session:', error);
        res.status(500).json({ error: 'Failed to create session' });
    }
});

app.get('/invite/:sessionId', (req, res) => {
    const { sessionId } = req.params;

    if (!sessionId || !isValidSessionId(sessionId)) {
        return res.status(400).send('Invalid sessionId');
    }

    const html = `<!doctype html>
<html>
    <head>
        <meta charset="utf-8">
        <title>Join Coding Vibe Session</title>
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <style>
            body { font-family: Arial, sans-serif; padding: 2rem; background: #f5f5f5; }
            .card { max-width: 560px; margin: 0 auto; border: 1px solid #ddd; padding: 2rem; border-radius: 8px; background: white; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
            .btn { display:inline-block; padding: .5rem 1rem; background:#6366f1; color:white; border-radius:4px; text-decoration:none; cursor: pointer; border: none; font-size: 1rem; }
            .btn:hover { background: #4f46e5; }
            h1 { color: #333; }
        </style>
    </head>
    <body>
        <div class="card">
            <h1>🎨 Coding Vibe Invitation</h1>
            <p>Session ID: <strong>${sessionId}</strong></p>
            <p>To join this session, open the Coding Vibe webview in VS Code and enter this Session ID.</p>
            <p><button class="btn" onclick="copyToClipboard()">Copy Session ID</button></p>
            <p style="margin-top:1rem;color:#666;font-size:0.9rem">If you have the VS Code extension, use the command to join a session and paste the ID.</p>
        </div>
        <script>
            function copyToClipboard() {
                const sessionId = '${sessionId}';
                if (navigator.clipboard) {
                    navigator.clipboard.writeText(sessionId).then(() => {
                        alert('Session ID copied to clipboard!');
                    }).catch(() => {
                        alert('Session ID: ' + sessionId);
                    });
                } else {
                    alert('Session ID: ' + sessionId);
                }
            }
        </script>
    </body>
</html>`;

    res.setHeader('Content-Type', 'text/html');
    res.send(html);
});

// Socket.IO connection handling
io.on('connection', (socket: Socket) => {
    console.log(`Client connected: ${socket.id}`);
    lastActivity.set(socket.id, Date.now());
    let currentSessionId: string | null = null;

    // Join session
    socket.on('joinSession', (data: { sessionId?: string; username?: string } = {}) => {
        try {
            const { sessionId, username: uname } = data;

            // Leave current session if necessary
            if (currentSessionId) {
                leaveCurrentSession();
            }

            // Set username
            const username = sanitizeInput(uname || 'Anonymous', MAX_USERNAME_LENGTH);
            socketUsernames.set(socket.id, username);

            // Join or create session
            currentSessionId = sessionId && isValidSessionId(sessionId)
                ? sessionId
                : generateSessionId();

            // Initialize session if new
            if (!sessions.has(currentSessionId)) {
                sessions.set(currentSessionId, new Set());
                sessionOwners.set(currentSessionId, socket.id);
                sessionRoles.set(currentSessionId, new Map([[socket.id, 'owner']]));
                socket.emit('session:created', { sessionId: currentSessionId });
            }

            // Add user to session
            sessions.get(currentSessionId)?.add(socket.id);
            socketToSession.set(socket.id, currentSessionId);

            // Set role
            const rolesMap = sessionRoles.get(currentSessionId) || new Map<string, Role>();
            if (!rolesMap.has(socket.id)) {
                rolesMap.set(socket.id, 'editor');
            }
            sessionRoles.set(currentSessionId, rolesMap);

            socket.join(currentSessionId);

            // Send confirmation
            socket.emit('sessionJoined', {
                sessionId: currentSessionId,
                username,
                role: rolesMap.get(socket.id),
                timestamp: new Date().toISOString()
            });

            // Update all users
            updateSessionUsers(currentSessionId);

            // Send chat history
            const history = sessionMessages.get(currentSessionId) || [];
            if (history.length > 0) {
                socket.emit('session:history', { sessionId: currentSessionId, messages: history });
            }

            lastActivity.set(socket.id, Date.now());
            console.log(`${socket.id} (${username}) joined session ${currentSessionId}`);
        } catch (error) {
            console.error('Error in joinSession:', error);
            socket.emit('error', { message: 'Failed to join session' });
        }
    });

    // Session messages
    socket.on('session:message', (data: { text: string; parentId?: string | null; quotedText?: string | null }) => {
        try {
            if (!currentSessionId) return;

            const role = getUserRole(currentSessionId, socket.id);
            if (role === 'reader') {
                socket.emit('permissionDenied', { reason: 'read-only' });
                return;
            }

            const text = sanitizeInput(data.text, MAX_MESSAGE_LENGTH);
            if (!text) return;

            const message: SessionMessage = {
                id: Math.random().toString(36).slice(2, 10),
                from: socketUsernames.get(socket.id) || 'Anonymous',
                text,
                parentId: data.parentId || null,
                quotedText: data.quotedText || null,
                timestamp: new Date().toISOString()
            };

            // Store in history
            const arr = sessionMessages.get(currentSessionId) || [];
            arr.push(message);
            if (arr.length > MAX_HISTORY) {
                arr.splice(0, arr.length - MAX_HISTORY);
            }
            sessionMessages.set(currentSessionId, arr);

            lastActivity.set(socket.id, Date.now());
            io.to(currentSessionId).emit('session:message', message);
        } catch (error) {
            console.error('Error in session:message:', error);
        }
    });

    // Document changes
    socket.on('documentChange', (data: { sessionId: string; documentUri: string; transform: any; userId?: string }) => {
        try {
            if (!data?.sessionId || !currentSessionId) return;

            const role = getUserRole(data.sessionId, socket.id);
            if (role === 'reader') {
                socket.emit('permissionDenied', { reason: 'read-only' });
                return;
            }

            console.log(`documentChange from ${socket.id} for session ${data.sessionId}`);
            socket.to(data.sessionId).emit('documentChange', data);

            const version = data.transform?.version ?? null;
            socket.emit('documentChangeAck', {
                sessionId: data.sessionId,
                documentUri: data.documentUri,
                version
            });

            lastActivity.set(socket.id, Date.now());
        } catch (error) {
            console.error('Error in documentChange:', error);
        }
    });

    // Cursor changes
    socket.on('cursorChange', (data: { sessionId: string; documentUri: string; cursor: any }) => {
        try {
            if (!data?.sessionId || !currentSessionId) return;
            socket.to(data.sessionId).emit('cursorChange', data);
            lastActivity.set(socket.id, Date.now());
        } catch (error) {
            console.error('Error in cursorChange:', error);
        }
    });

    // Heartbeat
    socket.on('heartbeat', () => {
        lastActivity.set(socket.id, Date.now());
    });

    // WebRTC signaling
    socket.on('webrtc:signal', (data: { sessionId: string; to?: string; type: string; sdp?: any; candidate?: any }) => {
        try {
            if (!data?.sessionId || !currentSessionId) return;

            if (data.to) {
                const target = io.sockets.sockets.get(data.to);
                target?.emit('webrtc:signal', { ...data, from: socket.id });
            } else {
                socket.to(data.sessionId).emit('webrtc:signal', { ...data, from: socket.id });
            }
        } catch (error) {
            console.error('Error in webrtc:signal:', error);
        }
    });

    // Set role (owner only)
    socket.on('setRole', (data: { sessionId: string; targetSocketId: string; role: Role }) => {
        try {
            if (!data?.sessionId) return;

            const owner = sessionOwners.get(data.sessionId);
            if (owner !== socket.id) {
                socket.emit('permissionDenied', { reason: 'not-owner' });
                return;
            }

            const roles = sessionRoles.get(data.sessionId) || new Map<string, Role>();
            roles.set(data.targetSocketId, data.role);
            sessionRoles.set(data.sessionId, roles);

            if (data.role === 'owner') {
                sessionOwners.set(data.sessionId, data.targetSocketId);
            }

            updateSessionUsers(data.sessionId);
        } catch (error) {
            console.error('Error in setRole:', error);
        }
    });

    // Disconnect
    socket.on('disconnect', () => {
        console.log(`Client disconnected: ${socket.id}`);
        if (currentSessionId) {
            leaveCurrentSession();
        }
        lastActivity.delete(socket.id);
        socketUsernames.delete(socket.id);
        socketToSession.delete(socket.id);
    });

    // Leave current session
    function leaveCurrentSession() {
        if (!currentSessionId) return;

        const session = sessions.get(currentSessionId);
        if (session) {
            session.delete(socket.id);

            // Clean up empty session
            if (session.size === 0) {
                cleanupSession(currentSessionId);
            } else {
                // Transfer ownership if needed
                const owner = sessionOwners.get(currentSessionId);
                if (owner === socket.id) {
                    transferOwnership(currentSessionId, socket.id);
                }

                // Update remaining users
                updateSessionUsers(currentSessionId);
                socket.to(currentSessionId).emit('userLeft', {
                    userId: socket.id,
                    username: socketUsernames.get(socket.id) || 'Anonymous',
                    timestamp: new Date().toISOString()
                });
            }
        }

        // Clean up role mapping
        const roles = sessionRoles.get(currentSessionId);
        if (roles) {
            roles.delete(socket.id);
        }

        socket.leave(currentSessionId);
        socketToSession.delete(socket.id);
        currentSessionId = null;
    }
});

// Inactivity check (consolidated)
setInterval(() => {
    const now = Date.now();
    for (const [socketId, ts] of Array.from(lastActivity.entries())) {
        if (now - ts > INACTIVITY_LIMIT_MS) {
            const socket = io.sockets.sockets.get(socketId);
            if (socket) {
                console.log(`Disconnecting inactive socket ${socketId}`);
                try {
                    socket.emit('inactivity:timeout', { reason: 'inactive' });
                    socket.disconnect(true);
                } catch (error) {
                    console.error('Error disconnecting socket:', error);
                }
            }
            lastActivity.delete(socketId);
        }
    }
}, INACTIVITY_CHECK_INTERVAL_MS);

// Error handling
process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled rejection at:', promise, 'reason:', reason);
});

// Start server
httpServer.listen(PORT, () => {
    console.log(`🚀 Server started on port ${PORT}`);
    console.log(`📡 WebSocket available at ws://localhost:${PORT}`);
    console.log(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
});

export { };