import * as vscode from 'vscode';
import * as fs from 'fs';
import { io, Socket } from 'socket.io-client';

// ============================================================================
// INTERFACES ET TYPES
// ============================================================================

interface Position {
    line: number;
    character: number;
}

interface Range {
    start: Position;
    end: Position;
}

interface CursorPosition {
    position: Position;
    selection: Range;
    visibleRanges: Range[];
}

interface UserCursor {
    userId: string;
    username: string;
    color: string;
    position: CursorPosition;
    lastSeen: number;
}

interface DocumentChange {
    range: Range;
    text: string;
    rangeOffset: number;
    rangeLength: number;
}

interface OperationalTransform {
    version: number;
    operations: DocumentChange[];
    userId: string;
    timestamp: number;
}

interface DocumentState {
    version: number;
    cursors: Map<string, UserCursor>;
    content: string;
    pendingOperations: OperationalTransform[];
    lastSyncedVersion: number;
}

interface ConflictResolution {
    type: 'merge' | 'overwrite' | 'reject';
    resolvedContent?: string;
    conflictingChanges?: DocumentChange[];
}

interface User {
    id: string;
    username: string;
    isCurrentUser: boolean;
    status: 'online' | 'away' | 'offline';
    lastSeen?: string;
}

interface Session {
    id: string;
    hostId: string;
    users: Map<string, User>;
    documents: Map<string, DocumentState>;
    createdAt: string;
    isActive: boolean;
}

interface SessionState {
    currentSession: Session | null;
    currentUser: User | null;
    socket: Socket | null;
    isConnected: boolean;
    lastActivity: number;
    currentPanel: vscode.WebviewPanel | undefined;
    sessionId: string | null;
    username: string;
    isActive: boolean;
}

interface WebviewMessage {
    command: string;
    serverUrl?: string;
    username?: string;
    sessionId?: string;
    text?: string;
    message?: string;
}

// ============================================================================
// ÉNUMÉRATIONS
// ============================================================================

export enum Commands {
    StartSession = 'coding-vibe.startSession',
    JoinSession = 'coding-vibe.joinSession',
    StopSession = 'coding-vibe.stopSession',
    LeaveSession = 'coding-vibe.leaveSession',
    InviteParticipants = 'coding-vibe.inviteParticipants',
    OpenCollaboration = 'coding-vibe.openCollaboration'
}

enum SocketEvents {
    Connect = 'connect',
    Disconnect = 'disconnect',
    ConnectError = 'connect_error',
    SessionCreated = 'session:created',
    SessionUsers = 'session:users',
    SessionMessage = 'session:message',
    SessionUpdate = 'sessionUpdate',
    UserJoined = 'userJoined',
    UserLeft = 'userLeft',
    JoinSession = 'joinSession',
    LeaveSession = 'leaveSession',
    ChatMessage = 'chatMessage',
    DocumentChange = 'documentChange',
    DocumentSync = 'documentSync',
    CursorChange = 'cursorChange',
    ConflictDetected = 'conflictDetected',
    Error = 'error'
}

// ============================================================================
// GESTIONNAIRE DE TRANSFORMATION OPÉRATIONNELLE
// ============================================================================

class OperationalTransformManager {
    private static instance: OperationalTransformManager;

    private constructor() { }

    static getInstance(): OperationalTransformManager {
        if (!OperationalTransformManager.instance) {
            OperationalTransformManager.instance = new OperationalTransformManager();
        }
        return OperationalTransformManager.instance;
    }

    /**
     * Transforme deux opérations concurrentes pour maintenir la cohérence.
     * Cette implémentation gère les insertions et suppressions basiques, mais peut être étendue pour des cas plus complexes.
     */
    transform(op1: DocumentChange, op2: DocumentChange): [DocumentChange, DocumentChange] {
        const transformed1 = { ...op1 };
        const transformed2 = { ...op2 };

        // Si op2 est avant op1, ajuster l'offset de op1
        if (op2.rangeOffset < op1.rangeOffset) {
            const delta = op2.text.length - op2.rangeLength;
            transformed1.rangeOffset += delta;
        }
        // Si op1 est avant op2, ajuster l'offset de op2
        else if (op1.rangeOffset < op2.rangeOffset) {
            const delta = op1.text.length - op1.rangeLength;
            transformed2.rangeOffset += delta;
        }
        // Opérations qui se chevauchent - besoin de résolution de conflit
        else if (this.operationsOverlap(op1, op2)) {
            return this.resolveOverlappingOperations(op1, op2);
        }

        return [transformed1, transformed2];
    }

    /**
     * Vérifie si deux opérations se chevauchent.
     */
    private operationsOverlap(op1: DocumentChange, op2: DocumentChange): boolean {
        const op1End = op1.rangeOffset + op1.rangeLength;
        const op2End = op2.rangeOffset + op2.rangeLength;

        return !(op1End <= op2.rangeOffset || op2End <= op1.rangeOffset);
    }

    /**
     * Résout les opérations qui se chevauchent en priorisant l'opération avec l'offset le plus petit.
     */
    private resolveOverlappingOperations(
        op1: DocumentChange,
        op2: DocumentChange
    ): [DocumentChange, DocumentChange] {
        if (op1.rangeOffset < op2.rangeOffset) {
            return [
                op1,
                {
                    ...op2,
                    rangeOffset: op1.rangeOffset + op1.text.length
                }
            ];
        } else {
            return [
                {
                    ...op1,
                    rangeOffset: op2.rangeOffset + op2.text.length
                },
                op2
            ];
        }
    }

    /**
     * Applique une série d'opérations transformées au contenu.
     */
    applyOperations(content: string, operations: DocumentChange[]): string {
        let result = content;

        // Trier les opérations par offset décroissant pour éviter les décalages incorrects
        const sortedOps = [...operations].sort((a, b) => b.rangeOffset - a.rangeOffset);

        for (const op of sortedOps) {
            const before = result.substring(0, op.rangeOffset);
            const after = result.substring(op.rangeOffset + op.rangeLength);
            result = before + op.text + after;
        }

        return result;
    }

    /**
     * Détecte et résout les conflits entre plusieurs transformations.
     * Tente une fusion séquentielle ; en cas d'échec, rejette.
     */
    resolveConflicts(
        baseContent: string,
        localOps: OperationalTransform[],
        remoteOps: OperationalTransform[]
    ): ConflictResolution {
        // Tri par timestamp pour ordre déterministe
        const allOps = [...localOps, ...remoteOps].sort((a, b) => a.timestamp - b.timestamp);

        try {
            let content = baseContent;
            const appliedOps: DocumentChange[] = [];

            for (const transform of allOps) {
                for (const op of transform.operations) {
                    let transformedOp = { ...op };
                    for (const appliedOp of appliedOps) {
                        [transformedOp] = this.transform(transformedOp, appliedOp);
                    }

                    content = this.applyOperations(content, [transformedOp]);
                    appliedOps.push(transformedOp);
                }
            }

            return {
                type: 'merge',
                resolvedContent: content
            };
        } catch (error) {
            console.error('Erreur lors de la résolution de conflits:', error);
            return {
                type: 'reject',
                conflictingChanges: allOps.flatMap(t => t.operations)
            };
        }
    }
}

// ============================================================================
// GESTIONNAIRE DE DOCUMENTS PARTAGÉS (AMÉLIORÉ)
// ============================================================================

class SharedDocumentManager {
    private static instance: SharedDocumentManager;
    private documentStates = new Map<string, DocumentState>();
    private documentSubscriptions = new Map<string, vscode.Disposable[]>();
    private cursorDecorations = new Map<string, Map<string, vscode.TextEditorDecorationType>>();
    private userColors = new Map<string, string>();
    private activeEditors = new Map<string, vscode.TextEditor>();
    private otManager = OperationalTransformManager.getInstance();
    private changeBuffer = new Map<string, NodeJS.Timeout>();
    private readonly DEBOUNCE_DELAY = 150; // ms pour debouncing des changements

    private constructor() { }

    static getInstance(): SharedDocumentManager {
        if (!SharedDocumentManager.instance) {
            SharedDocumentManager.instance = new SharedDocumentManager();
        }
        return SharedDocumentManager.instance;
    }

    /**
     * Suit un document pour le partage collaboratif.
     * Ignore les documents non fichier ou déjà suivis.
     */
    trackDocument(editor: vscode.TextEditor): void {
        const document = editor.document;
        const uri = document.uri.toString();

        if (document.uri.scheme !== 'file') {
            return;
        }

        if (this.documentSubscriptions.has(uri)) {
            this.activeEditors.set(uri, editor);
            return;
        }

        if (!this.documentStates.has(uri)) {
            this.documentStates.set(uri, {
                version: 0,
                cursors: new Map<string, UserCursor>(),
                content: document.getText(),
                pendingOperations: [],
                lastSyncedVersion: 0
            });
        }

        this.activeEditors.set(uri, editor);

        const disposables: vscode.Disposable[] = [
            vscode.workspace.onDidChangeTextDocument(event => {
                if (event.document.uri.toString() === uri) {
                    this.handleDocumentChange(event);
                }
            }),
            vscode.window.onDidChangeTextEditorSelection(event => {
                if (event.textEditor.document.uri.toString() === uri) {
                    this.handleCursorChange(event);
                }
            }),
            vscode.window.onDidChangeActiveTextEditor(activeEditor => {
                if (activeEditor?.document.uri.toString() === uri) {
                    this.activeEditors.set(uri, activeEditor);
                    this.updateCursorDecorations(uri);
                }
            })
        ];

        this.documentSubscriptions.set(uri, disposables);

        this.syncDocumentWithServer(uri);
    }

    /**
     * Gère les changements de document avec debouncing pour optimiser les envois réseau.
     */
    private handleDocumentChange(event: vscode.TextDocumentChangeEvent): void {
        if (!sessionState.currentSession || !sessionState.currentUser) {
            return;
        }

        const uri = event.document.uri.toString();
        const documentState = this.documentStates.get(uri);

        if (!documentState) {
            return;
        }

        if (this.changeBuffer.has(uri)) {
            clearTimeout(this.changeBuffer.get(uri)!);
        }

        this.changeBuffer.set(uri, setTimeout(() => {
            this.processDocumentChange(uri, event, documentState);
            this.changeBuffer.delete(uri);
        }, this.DEBOUNCE_DELAY));
    }

    /**
     * Traite un changement de document : met à jour l'état local et émet vers le serveur.
     */
    private processDocumentChange(
        uri: string,
        event: vscode.TextDocumentChangeEvent,
        documentState: DocumentState
    ): void {
        const newContent = event.document.getText();
        documentState.content = newContent;
        documentState.version++;

        const operations: DocumentChange[] = event.contentChanges.map(change => ({
            range: {
                start: { line: change.range.start.line, character: change.range.start.character },
                end: { line: change.range.end.line, character: change.range.end.character }
            },
            text: change.text,
            rangeOffset: change.rangeOffset,
            rangeLength: change.rangeLength
        }));

        const transform: OperationalTransform = {
            version: documentState.version,
            operations,
            userId: sessionState.currentUser!.id,
            timestamp: Date.now()
        };

        documentState.pendingOperations.push(transform);

        if (sessionState.socket?.connected) {
            sessionState.socket.emit(SocketEvents.DocumentChange, {
                sessionId: sessionState.currentSession!.id,
                documentUri: uri,
                transform,
                content: newContent,
                userId: sessionState.currentUser!.id
            });
        }
    }

    /**
     * Gère les changements de curseur et émet vers le serveur (throttled implicitement par événements).
     */
    private handleCursorChange(event: vscode.TextEditorSelectionChangeEvent): void {
        if (!sessionState.currentSession || !sessionState.currentUser) {
            return;
        }

        const uri = event.textEditor.document.uri.toString();
        const documentState = this.documentStates.get(uri);

        if (!documentState) {
            return;
        }

        const userId = sessionState.currentUser.id;
        const cursor: UserCursor = {
            userId,
            username: sessionState.currentUser.username,
            color: this.getUserColor(userId),
            position: {
                position: {
                    line: event.selections[0].active.line,
                    character: event.selections[0].active.character
                },
                selection: {
                    start: {
                        line: event.selections[0].start.line,
                        character: event.selections[0].start.character
                    },
                    end: {
                        line: event.selections[0].end.line,
                        character: event.selections[0].end.character
                    }
                },
                visibleRanges: event.textEditor.visibleRanges.map(range => ({
                    start: { line: range.start.line, character: range.start.character },
                    end: { line: range.end.line, character: range.end.character }
                }))
            },
            lastSeen: Date.now()
        };

        documentState.cursors.set(userId, cursor);

        if (sessionState.socket?.connected) {
            sessionState.socket.emit(SocketEvents.CursorChange, {
                sessionId: sessionState.currentSession.id,
                documentUri: uri,
                cursor
            });
        }

        this.updateCursorDecorations(uri);
    }

    /**
     * Génère une couleur HSL unique basée sur l'ID utilisateur.
     */
    private getUserColor(userId: string): string {
        if (!this.userColors.has(userId)) {
            const hue = (Array.from(userId).reduce((a, b) => a + b.charCodeAt(0), 0) % 360);
            this.userColors.set(userId, `hsl(${hue}, 70%, 60%)`);
        }
        return this.userColors.get(userId)!;
    }

    /**
     * Met à jour les décorations de curseur pour les autres utilisateurs.
     * Utilise des décorations supportées par VS Code (background et after content).
     */
    private updateCursorDecorations(uri: string): void {
        const documentState = this.documentStates.get(uri);
        const editor = this.activeEditors.get(uri);

        if (!documentState || !editor) {
            return;
        }

        this.clearCursorDecorations(uri);

        const decorationsMap = new Map<string, vscode.TextEditorDecorationType>();

        for (const [userId, cursor] of documentState.cursors.entries()) {
            if (userId === sessionState.currentUser?.id) {
                continue;
            }

            if (Date.now() - cursor.lastSeen > 30000) {
                continue;
            }

            const decorationType = vscode.window.createTextEditorDecorationType({
                backgroundColor: `${cursor.color}40`, // Semi-transparent highlight
                border: `1px solid ${cursor.color}`,
                after: {
                    contentText: ` ${cursor.username} `,
                    backgroundColor: cursor.color,
                    color: '#ffffff',
                    fontWeight: 'bold',
                    margin: '0 0 0 4px'
                }
            });

            decorationsMap.set(userId, decorationType);

            const position = new vscode.Position(
                cursor.position.position.line,
                cursor.position.position.character
            );

            const range = new vscode.Range(position, position);

            editor.setDecorations(decorationType, [{ range }]);
        }

        this.cursorDecorations.set(uri, decorationsMap);
    }

    /**
     * Rafraîchit les décorations de curseur pour un document.
     */
    refreshCursorDecorations(uri: string): void {
        this.updateCursorDecorations(uri);
    }

    /**
     * Nettoie les décorations de curseur pour un document ou tous.
     */
    private clearCursorDecorations(uri?: string): void {
        if (uri) {
            const decorations = this.cursorDecorations.get(uri);
            if (decorations) {
                decorations.forEach(decoration => decoration.dispose());
                decorations.clear();
            }
            this.cursorDecorations.delete(uri);
        } else {
            this.cursorDecorations.forEach(decorations => {
                decorations.forEach(decoration => decoration.dispose());
                decorations.clear();
            });
            this.cursorDecorations.clear();
        }
    }

    /**
     * Applique les changements distants avec résolution de conflits si nécessaire.
     */
    async applyRemoteChanges(
        uri: string,
        transform: OperationalTransform
    ): Promise<boolean> {
        const editor = this.activeEditors.get(uri);
        const documentState = this.documentStates.get(uri);

        if (!editor || !documentState) {
            return false;
        }

        if (documentState.pendingOperations.length > 0) {
            const resolution = this.otManager.resolveConflicts(
                documentState.content,
                documentState.pendingOperations,
                [transform]
            );

            if (resolution.type === 'merge' && resolution.resolvedContent) {
                const success = await this.replaceDocumentContent(editor, resolution.resolvedContent);
                if (success) {
                    documentState.content = resolution.resolvedContent;
                    documentState.pendingOperations = [];
                    documentState.lastSyncedVersion = transform.version;
                }
                return success;
            } else if (resolution.type === 'reject') {
                await this.handleConflictError(uri, resolution);
                return false;
            }
        }

        try {
            const newContent = this.otManager.applyOperations(
                documentState.content,
                transform.operations
            );

            const success = await this.replaceDocumentContent(editor, newContent);
            if (success) {
                documentState.content = newContent;
                documentState.version = transform.version;
                documentState.lastSyncedVersion = transform.version;
            }
            return success;
        } catch (error) {
            console.error('Erreur lors de l\'application des changements distants:', error);
            return false;
        }
    }

    /**
     * Remplace le contenu d'un document de manière atomique.
     */
    private async replaceDocumentContent(
        editor: vscode.TextEditor,
        newContent: string
    ): Promise<boolean> {
        const document = editor.document;
        const fullRange = new vscode.Range(
            document.positionAt(0),
            document.positionAt(document.getText().length)
        );

        return await editor.edit(editBuilder => {
            editBuilder.replace(fullRange, newContent);
        }, {
            undoStopBefore: true,
            undoStopAfter: true
        });
    }

    /**
     * Gère les conflits non résolubles en demandant à l'utilisateur.
     */
    private async handleConflictError(uri: string, resolution: ConflictResolution): Promise<void> {
        const choice = await vscode.window.showErrorMessage(
            'Conflit détecté lors de la synchronisation. Que souhaitez-vous faire ?',
            'Garder ma version',
            'Synchroniser avec le serveur',
            'Annuler'
        );

        if (choice === 'Synchroniser avec le serveur') {
            this.syncDocumentWithServer(uri);
        } else if (choice === 'Garder ma version') {
            this.forceSyncToServer(uri);
        }
    }

    /**
     * Demande une synchronisation complète avec le serveur.
     */
    private syncDocumentWithServer(uri: string): void {
        if (!sessionState.socket?.connected || !sessionState.currentSession) {
            return;
        }

        sessionState.socket.emit(SocketEvents.DocumentSync, {
            sessionId: sessionState.currentSession.id,
            documentUri: uri,
            requestFullSync: true
        });
    }

    /**
     * Force l'envoi de la version locale au serveur.
     */
    private forceSyncToServer(uri: string): void {
        const documentState = this.documentStates.get(uri);
        if (!documentState || !sessionState.socket?.connected || !sessionState.currentSession) {
            return;
        }

        sessionState.socket.emit(SocketEvents.DocumentSync, {
            sessionId: sessionState.currentSession.id,
            documentUri: uri,
            content: documentState.content,
            version: documentState.version,
            forceOverwrite: true
        });
    }

    /**
     * Arrête de suivre un document et nettoie les ressources.
     */
    untrackDocument(uri: string): void {
        const disposables = this.documentSubscriptions.get(uri);
        if (disposables) {
            disposables.forEach(d => d.dispose());
            this.documentSubscriptions.delete(uri);
        }

        this.clearCursorDecorations(uri);
        this.documentStates.delete(uri);
        this.activeEditors.delete(uri);
    }

    /**
     * Nettoie toutes les ressources du manager.
     */
    dispose(): void {
        this.clearCursorDecorations();

        this.documentSubscriptions.forEach(disposables => {
            disposables.forEach(d => d.dispose());
        });
        this.documentSubscriptions.clear();

        this.changeBuffer.forEach(timeout => clearTimeout(timeout));
        this.changeBuffer.clear();

        this.documentStates.clear();
        this.userColors.clear();
        this.activeEditors.clear();
    }
}

// ============================================================================
// VARIABLES GLOBALES
// ============================================================================

const activeSessions = new Map<string, Session>();
const sessionState: SessionState = {
    isActive: false,
    currentPanel: undefined,
    socket: null,
    sessionId: null,
    username: 'User',
    currentSession: null,
    currentUser: null,
    isConnected: false,
    lastActivity: Date.now()
};

const documentManager = SharedDocumentManager.getInstance();
let extensionContext: vscode.ExtensionContext;
let activityCheckInterval: NodeJS.Timeout | undefined;
let heartbeatInterval: NodeJS.Timeout | undefined;
let presenceStatusBar: vscode.StatusBarItem | undefined;

// ============================================================================
// UTILITAIRES
// ============================================================================

function generateSessionId(): string {
    return Math.random().toString(36).substring(2, 10).toUpperCase();
}

function generateUserId(): string {
    return `user_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
}

function updateContext(): void {
    vscode.commands.executeCommand(
        'setContext',
        'coding-vibe:inSession',
        sessionState.isActive
    );
}

/**
 * Ouvre ou révèle le panneau WebView pour la collaboration (chat + UI session).
 */
function openCollaborationPanel(): void {
    if (!extensionContext) return;

    if (sessionState.currentPanel) {
        sessionState.currentPanel.reveal(vscode.ViewColumn.One);
        return;
    }

    const panel = vscode.window.createWebviewPanel(
        'codingVibe.collaboration',
        'Coding Vibe - Collaboration',
        vscode.ViewColumn.One,
        {
            enableScripts: true,
            retainContextWhenHidden: true
        }
    );

    try {
        const htmlPath = extensionContext.asAbsolutePath('src/webview/collaboration.html');
        const html = fs.readFileSync(htmlPath, 'utf8');
        panel.webview.html = html;
    } catch (err) {
        console.error('Erreur lors du chargement de la WebView:', err);
        panel.webview.html = `<body><h2>Erreur de chargement de la WebView</h2><pre>${String(err)}</pre></body>`;
    }

    panel.webview.onDidReceiveMessage(async (msg: WebviewMessage) => {
        if (!msg || !msg.command) return;

        switch (msg.command) {
            case 'connect': {
                const serverUrl = msg.serverUrl || 'http://localhost:3000';
                const username = msg.username || sessionState.username || 'Anonymous';
                const sessionId = msg.sessionId || undefined;

                if (!sessionState.currentUser) {
                    sessionState.currentUser = {
                        id: generateUserId(),
                        username,
                        isCurrentUser: true,
                        status: 'online'
                    };
                }

                sessionState.username = username;
                sessionState.sessionId = sessionId || sessionState.sessionId;

                try {
                    await connectToServer(serverUrl, username, sessionId);
                    sessionState.isActive = true;
                    updateContext();
                } catch (e) {
                    handleError('Connexion WebView', e);
                }
                break;
            }

            case 'disconnect': {
                cleanupSession();
                break;
            }

            case 'sendMessage': {
                if (!msg.message || !sessionState.socket?.connected || !sessionState.currentSession) {
                    vscode.window.showWarningMessage('Non connecté au serveur');
                    return;
                }
                sessionState.socket.emit(SocketEvents.SessionMessage, {
                    sessionId: sessionState.currentSession.id,
                    text: msg.message,
                    parentId: (msg as any).parentId || null,
                    quotedText: (msg as any).quotedText || null
                });
                break;
            }

            case 'webrtc:signal': {
                if (!(msg as any).signal || !sessionState.socket?.connected || !sessionState.currentSession) return;
                const signal = (msg as any).signal;
                sessionState.socket.emit('webrtc:signal', { ...signal, sessionId: sessionState.currentSession.id });
                break;
            }

            default:
                console.warn('Message WebView inconnu:', msg.command);
        }
    }, undefined, extensionContext.subscriptions);

    panel.onDidDispose(() => {
        sessionState.currentPanel = undefined;
    }, null, extensionContext.subscriptions);

    sessionState.currentPanel = panel;
}

function handleError(context: string, error: unknown): void {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`${context}:`, error);
    vscode.window.showErrorMessage(`${context}: ${errorMessage}`);
}

// ============================================================================
// GESTION DES SESSIONS
// ============================================================================

async function createSession(username: string): Promise<Session> {
    if (sessionState.currentSession) {
        throw new Error('Une session est déjà active');
    }

    const sessionId = generateSessionId();
    const userId = generateUserId();
    const user: User = {
        id: userId,
        username,
        isCurrentUser: true,
        status: 'online'
    };

    const session: Session = {
        id: sessionId,
        hostId: userId,
        users: new Map([[userId, user]]),
        documents: new Map(),
        createdAt: new Date().toISOString(),
        isActive: true
    };

    sessionState.currentSession = session;
    sessionState.currentUser = user;
    sessionState.sessionId = sessionId;
    activeSessions.set(sessionId, session);

    await extensionContext.globalState.update(`session:${sessionId}`, {
        id: sessionId,
        hostId: userId,
        createdAt: session.createdAt
    });

    vscode.window.visibleTextEditors.forEach(editor => {
        documentManager.trackDocument(editor);
    });

    return session;
}

async function joinExistingSession(sessionId: string, username: string): Promise<Session> {
    if (sessionState.currentSession) {
        throw new Error('Vous êtes déjà dans une session');
    }

    const session = activeSessions.get(sessionId);
    if (!session) {
        throw new Error('Session introuvable');
    }

    const userId = generateUserId();
    const user: User = {
        id: userId,
        username,
        isCurrentUser: true,
        status: 'online'
    };

    session.users.set(userId, user);
    sessionState.currentSession = session;
    sessionState.currentUser = user;
    sessionState.sessionId = sessionId;

    broadcastSessionUpdate(session);

    vscode.window.visibleTextEditors.forEach(editor => {
        documentManager.trackDocument(editor);
    });

    return session;
}

async function leaveSession(userId: string): Promise<void> {
    if (!sessionState.currentSession) return;

    const session = sessionState.currentSession;
    const user = session.users.get(userId);

    if (user) {
        if (session.hostId === userId) {
            await handleHostLeaving(session, userId);
        } else {
            session.users.delete(userId);
            broadcastSessionUpdate(session);
        }
    }

    if (userId === sessionState.currentUser?.id) {
        cleanupSession();
    }
}

async function handleHostLeaving(session: Session, hostId: string): Promise<void> {
    const newHost = Array.from(session.users.values()).find(user => user.id !== hostId);

    if (newHost) {
        session.hostId = newHost.id;
        session.users.delete(hostId);
        broadcastSessionUpdate(session);
        vscode.window.showInformationMessage(`${newHost.username} est maintenant l'hôte de la session`);
    } else {
        await endSession(session.id);
    }
}

async function endSession(sessionId: string): Promise<void> {
    const session = activeSessions.get(sessionId);
    if (session) {
        session.isActive = false;
        activeSessions.delete(sessionId);
        await extensionContext.globalState.update(`session:${sessionId}`, undefined);
    }
}

function cleanupSession(): void {
    if (sessionState.currentUser && sessionState.currentSession) {
        updateUserStatus(sessionState.currentUser.id, 'offline');
        sessionState.currentSession.users.delete(sessionState.currentUser.id);

        if (sessionState.currentSession.users.size === 0) {
            activeSessions.delete(sessionState.currentSession.id);
        } else {
            broadcastSessionUpdate(sessionState.currentSession);
        }
    }

    if (sessionState.socket) {
        sessionState.socket.emit(SocketEvents.LeaveSession);
        sessionState.socket.disconnect();
        sessionState.socket = null;
    }

    documentManager.dispose();

    sessionState.currentSession = null;
    sessionState.currentUser = null;
    sessionState.isConnected = false;
    sessionState.currentPanel = undefined;
    sessionState.isActive = false;
    sessionState.sessionId = null;

    extensionContext.globalState.update('currentSessionId', undefined);
    extensionContext.globalState.update('currentUserId', undefined);

    updateContext();
}

// ============================================================================
// GESTION DES UTILISATEURS
// ============================================================================

function updateUserStatus(userId: string, status: User['status']): void {
    if (!sessionState.currentSession) return;

    const user = sessionState.currentSession.users.get(userId);
    if (user) {
        user.status = status;
        user.lastSeen = status === 'offline' ? new Date().toISOString() : undefined;
        broadcastSessionUpdate(sessionState.currentSession);
    }
}

function updateActivity(): void {
    sessionState.lastActivity = Date.now();
    if (sessionState.currentUser) {
        updateUserStatus(sessionState.currentUser.id, 'online');
    }

    if (sessionState.socket?.connected) {
        sessionState.socket.emit('heartbeat', { sessionId: sessionState.currentSession?.id });
    }
}

function startActivityMonitoring(): void {
    if (activityCheckInterval) clearInterval(activityCheckInterval);

    activityCheckInterval = setInterval(() => {
        const inactiveTime = Date.now() - sessionState.lastActivity;
        if (inactiveTime > 300000 && sessionState.currentUser) { // 5 minutes
            updateUserStatus(sessionState.currentUser.id, 'away');
        }
    }, 60000); // Check every minute

    if (heartbeatInterval) clearInterval(heartbeatInterval);
    heartbeatInterval = setInterval(() => {
        if (sessionState.socket?.connected) {
            sessionState.socket.emit('heartbeat', { sessionId: sessionState.currentSession?.id });
        }
    }, 60000);
}

function stopActivityMonitoring(): void {
    if (activityCheckInterval) {
        clearInterval(activityCheckInterval);
        activityCheckInterval = undefined;
    }
    if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = undefined;
    }
}

// ============================================================================
// GESTION DU SOCKET
// ============================================================================

function setupSocketListeners(socket: Socket): void {
    socket.on(SocketEvents.DocumentChange, async (data: {
        sessionId: string;
        documentUri: string;
        transform: OperationalTransform;
        userId: string;
    }) => {
        if (!sessionState.currentSession || sessionState.currentSession.id !== data.sessionId || data.userId === sessionState.currentUser?.id) {
            return;
        }

        if (!sessionState.currentSession.documents.has(data.documentUri)) {
            sessionState.currentSession.documents.set(data.documentUri, {
                version: 0,
                cursors: new Map(),
                content: '',
                pendingOperations: [],
                lastSyncedVersion: 0
            });
        }

        await documentManager.applyRemoteChanges(data.documentUri, data.transform);
    });

    socket.on(SocketEvents.DocumentSync, (data: {
        sessionId: string;
        documentUri: string;
        content: string;
        version: number;
    }) => {
        if (!sessionState.currentSession || sessionState.currentSession.id !== data.sessionId) {
            return;
        }

        const documentState = sessionState.currentSession.documents.get(data.documentUri);
        if (documentState) {
            documentState.content = data.content;
            documentState.version = data.version;
            documentState.lastSyncedVersion = data.version;
            documentState.pendingOperations = [];
        }
    });

    socket.on(SocketEvents.CursorChange, (data: {
        sessionId: string;
        documentUri: string;
        cursor: UserCursor;
    }) => {
        if (!sessionState.currentSession || sessionState.currentSession.id !== data.sessionId || data.cursor.userId === sessionState.currentUser?.id) {
            return;
        }

        if (!sessionState.currentSession.documents.has(data.documentUri)) {
            sessionState.currentSession.documents.set(data.documentUri, {
                version: 0,
                cursors: new Map(),
                content: '',
                pendingOperations: [],
                lastSyncedVersion: 0
            });
        }

        const documentState = sessionState.currentSession.documents.get(data.documentUri)!;
        documentState.cursors.set(data.cursor.userId, {
            ...data.cursor,
            lastSeen: Date.now()
        });

        const editor = vscode.window.activeTextEditor;
        if (editor && editor.document.uri.toString() === data.documentUri) {
            documentManager.trackDocument(editor);
            documentManager.refreshCursorDecorations(data.documentUri);
        }
    });

    socket.on('documentChangeAck', (data: { sessionId: string; documentUri: string; version: number | null }) => {
        if (!data || !data.sessionId || data.sessionId !== sessionState.currentSession?.id || !data.documentUri || data.version == null) return;

        const documentState = sessionState.currentSession.documents.get(data.documentUri);
        if (documentState) {
            documentState.pendingOperations = documentState.pendingOperations.filter(op => op.version > data.version!);
        }
    });

    socket.on(SocketEvents.ConflictDetected, async (data: {
        sessionId: string;
        documentUri: string;
        conflictingUsers: string[];
    }) => {
        if (!sessionState.currentSession || sessionState.currentSession.id !== data.sessionId) {
            return;
        }

        const usernames = data.conflictingUsers
            .map(userId => sessionState.currentSession?.users.get(userId)?.username || userId)
            .join(', ');

        const choice = await vscode.window.showWarningMessage(
            `Conflit détecté avec: ${usernames}. Synchroniser maintenant ?`,
            'Synchroniser',
            'Ignorer'
        );

        if (choice === 'Synchroniser') {
            socket.emit(SocketEvents.DocumentSync, {
                sessionId: data.sessionId,
                documentUri: data.documentUri,
                requestFullSync: true
            });
        }
    });

    socket.on(SocketEvents.SessionUpdate, (sessionData: any) => {
        if (sessionState.currentSession?.id === sessionData.id) {
            updateLocalSession(sessionData);
        }
    });

    socket.on(SocketEvents.UserJoined, (userData: any) => {
        if (sessionState.currentSession) {
            const user: User = {
                ...userData,
                isCurrentUser: false,
                status: 'online'
            };
            sessionState.currentSession.users.set(user.id, user);
            broadcastSessionUpdate(sessionState.currentSession);

            vscode.window.showInformationMessage(`${user.username} a rejoint la session`);
        }
    });

    socket.on(SocketEvents.UserLeft, (userId: string) => {
        if (sessionState.currentSession?.users.has(userId)) {
            const user = sessionState.currentSession.users.get(userId);
            updateUserStatus(userId, 'offline');

            if (user) {
                vscode.window.showInformationMessage(`${user.username} a quitté la session`);
            }
        }
    });

    socket.on(SocketEvents.SessionCreated, (data: { sessionId: string }) => {
        sessionState.sessionId = data.sessionId;
        updateContext();

        sessionState.currentPanel?.webview.postMessage({
            command: 'sessionCreated',
            sessionId: data.sessionId
        });

        vscode.window.showInformationMessage(`Session créée: ${data.sessionId}`);
    });

    socket.on(SocketEvents.SessionUsers, (data: { users: Array<{ id: string; username: string }> }) => {
        sessionState.currentPanel?.webview.postMessage({
            command: 'updateParticipants',
            participants: data.users
        });
    });

    socket.on(SocketEvents.SessionMessage, (message: { from: string; text: string; timestamp?: string }) => {
        sessionState.currentPanel?.webview.postMessage({
            command: 'newMessage',
            username: message.from,
            message: message.text,
            timestamp: message.timestamp || new Date().toISOString()
        });
    });

    socket.on('webrtc:signal', (data: any) => {
        sessionState.currentPanel?.webview.postMessage({ command: 'webrtc:signal', signal: data });
    });

    socket.on('permissionDenied', (data: { reason?: string }) => {
        const msg = data?.reason ? `Action refusée: ${data.reason}` : 'Action refusée par le serveur';
        sessionState.currentPanel?.webview.postMessage({ command: 'error', message: msg });
    });

    socket.on('session:history', (data: { sessionId: string; messages: Array<{ from: string; text: string; timestamp: string }> }) => {
        if (!data || data.sessionId !== sessionState.currentSession?.id) return;
        sessionState.currentPanel?.webview.postMessage({
            command: 'chatHistory',
            messages: data.messages || []
        });
    });

    socket.on(SocketEvents.Connect, () => {
        console.log('Connecté au serveur');
        sessionState.isConnected = true;

        sessionState.currentPanel?.webview.postMessage({
            command: 'connectionStatus',
            isConnected: true,
            socketId: socket.id
        });
    });

    socket.on(SocketEvents.Disconnect, (reason: string) => {
        console.log('Déconnecté du serveur:', reason);
        sessionState.isConnected = false;

        sessionState.currentPanel?.webview.postMessage({
            command: 'connectionStatus',
            isConnected: false,
            reason
        });

        if (reason === 'io server disconnect') {
            vscode.window.showWarningMessage('Déconnecté par le serveur. Tentative de reconnexion...');
        }
    });

    socket.on(SocketEvents.ConnectError, (error: Error) => {
        console.error('Erreur de connexion:', error);
        handleError('Erreur de connexion au serveur', error);
    });

    socket.on(SocketEvents.Error, (error: Error) => {
        console.error('Erreur socket:', error);
        handleError('Erreur de socket', error);
    });
}

function broadcastSessionUpdate(session: Session): void {
    if (!sessionState.socket?.connected) return;

    sessionState.socket.emit(SocketEvents.SessionUpdate, {
        sessionId: session.id,
        users: Array.from(session.users.values()),
        hostId: session.hostId,
        documents: Array.from(session.documents.keys())
    });
}

function updateLocalSession(sessionData: any): void {
    if (!sessionState.currentSession) return;

    if (sessionData.users) {
        sessionState.currentSession.users.clear();
        sessionData.users.forEach((userData: any) => {
            const user: User = {
                ...userData,
                isCurrentUser: userData.id === sessionState.currentUser?.id
            };
            sessionState.currentSession!.users.set(user.id, user);
        });
    }

    if (sessionData.hostId) {
        sessionState.currentSession.hostId = sessionData.hostId;
    }

    sessionState.currentPanel?.webview.postMessage({
        command: 'sessionUpdate',
        session: {
            id: sessionState.currentSession.id,
            users: Array.from(sessionState.currentSession.users.values()),
            hostId: sessionState.currentSession.hostId,
            documents: Array.from(sessionState.currentSession.documents.keys())
        }
    });

    updatePresenceStatusBar();
}

function updatePresenceStatusBar(): void {
    if (!presenceStatusBar) return;

    if (!sessionState.currentSession) {
        presenceStatusBar.hide();
        return;
    }

    const users = Array.from(sessionState.currentSession.users.values());
    const count = users.length;
    const names = users.slice(0, 4).map(u => u.username).join(', ');
    presenceStatusBar.text = `Coding Vibe: ${count} participant${count > 1 ? 's' : ''}${names ? ` — ${names}` : ''}`;
    presenceStatusBar.tooltip = `Participants: ${users.map(u => u.username).join(', ')}`;
    presenceStatusBar.show();
}

async function sendSharedUndo(): Promise<void> {
    if (!sessionState.socket?.connected || !sessionState.currentSession) {
        vscode.window.showWarningMessage('Pas de session active ou pas connecté au serveur');
        return;
    }

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showWarningMessage('Aucun éditeur actif');
        return;
    }

    const documentUri = editor.document.uri.toString();
    sessionState.socket.emit('undo', {
        sessionId: sessionState.currentSession.id,
        documentUri,
        userId: sessionState.currentUser?.id
    });
}

async function sendSharedRedo(): Promise<void> {
    if (!sessionState.socket?.connected || !sessionState.currentSession) {
        vscode.window.showWarningMessage('Pas de session active ou pas connecté au serveur');
        return;
    }

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showWarningMessage('Aucun éditeur actif');
        return;
    }

    const documentUri = editor.document.uri.toString();
    sessionState.socket.emit('redo', {
        sessionId: sessionState.currentSession.id,
        documentUri,
        userId: sessionState.currentUser?.id
    });
}

async function connectToServer(serverUrl: string, username: string, sessionId?: string): Promise<void> {
    try {
        if (sessionState.socket?.connected) {
            sessionState.socket.disconnect();
            sessionState.socket = null;
        }

        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Connexion au serveur...',
            cancellable: true
        }, async (progress, token) => {
            return new Promise<void>((resolve, reject) => {
                token.onCancellationRequested(() => reject(new Error('Connexion annulée')));

                const socket = io(serverUrl, {
                    transports: ['websocket', 'polling'],
                    reconnection: true,
                    reconnectionAttempts: 5,
                    reconnectionDelay: 1000,
                    timeout: 10000
                });

                const connectTimeout = setTimeout(() => {
                    socket.close();
                    reject(new Error('Délai de connexion dépassé'));
                }, 10000);

                socket.on(SocketEvents.Connect, () => {
                    clearTimeout(connectTimeout);
                    sessionState.socket = socket;
                    sessionState.isConnected = true;
                    setupSocketListeners(socket);

                    if (sessionId) {
                        socket.emit(SocketEvents.JoinSession, {
                            sessionId,
                            username,
                            userId: sessionState.currentUser?.id
                        });
                    } else {
                        socket.emit('createSession', { username });
                    }

                    resolve();
                });

                socket.on(SocketEvents.ConnectError, (error: Error) => {
                    clearTimeout(connectTimeout);
                    reject(error);
                });
            });
        });

        startActivityMonitoring();
    } catch (error) {
        handleError('Connexion au serveur', error);
        throw error;
    }
}

// ============================================================================
// ACTIVATION DE L'EXTENSION
// ============================================================================

export function activate(context: vscode.ExtensionContext) {
    extensionContext = context;

    console.log('Extension Coding Vibe activée');

    presenceStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    context.subscriptions.push(presenceStatusBar);

    context.subscriptions.push(
        vscode.commands.registerCommand('coding-vibe.sharedUndo', sendSharedUndo),
        vscode.commands.registerCommand('coding-vibe.sharedRedo', sendSharedRedo)
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(Commands.StartSession, async () => {
            try {
                const username = await vscode.window.showInputBox({
                    prompt: 'Entrez votre nom d\'utilisateur',
                    value: sessionState.username,
                    validateInput: value => value.trim().length < 3 ? 'Le nom doit contenir au moins 3 caractères' : null
                });

                if (!username) return;

                const serverUrl = await vscode.window.showInputBox({
                    prompt: 'URL du serveur',
                    value: 'http://localhost:3000',
                    validateInput: value => {
                        try {
                            new URL(value);
                            return null;
                        } catch {
                            return 'URL invalide';
                        }
                    }
                });

                if (!serverUrl) return;

                sessionState.username = username;
                const session = await createSession(username);
                await connectToServer(serverUrl, username);

                vscode.window.showInformationMessage(`Session créée: ${session.id}`);

                sessionState.isActive = true;
                updateContext();
            } catch (error) {
                handleError('Démarrage de session', error);
            }
        }),

        vscode.commands.registerCommand(Commands.OpenCollaboration, openCollaborationPanel),

        vscode.commands.registerCommand(Commands.JoinSession, async () => {
            try {
                const sessionId = await vscode.window.showInputBox({
                    prompt: 'ID de la session à rejoindre',
                    validateInput: value => value.trim().length === 0 ? 'L\'ID de session ne peut pas être vide' : null
                });

                if (!sessionId) return;

                const username = await vscode.window.showInputBox({
                    prompt: 'Entrez votre nom d\'utilisateur',
                    value: sessionState.username,
                    validateInput: value => value.trim().length < 3 ? 'Le nom doit contenir au moins 3 caractères' : null
                });

                if (!username) return;

                const serverUrl = await vscode.window.showInputBox({
                    prompt: 'URL du serveur',
                    value: 'http://localhost:3000',
                    validateInput: value => {
                        try {
                            new URL(value);
                            return null;
                        } catch {
                            return 'URL invalide';
                        }
                    }
                });

                if (!serverUrl) return;

                sessionState.username = username;
                await connectToServer(serverUrl, username, sessionId);
                await joinExistingSession(sessionId, username);

                vscode.window.showInformationMessage(`Vous avez rejoint la session: ${sessionId}`);

                sessionState.isActive = true;
                updateContext();
            } catch (error) {
                handleError('Rejoindre une session', error);
            }
        }),

        vscode.commands.registerCommand(Commands.LeaveSession, async () => {
            if (!sessionState.currentUser) {
                vscode.window.showWarningMessage('Vous n\'êtes pas dans une session');
                return;
            }

            const confirm = await vscode.window.showWarningMessage(
                'Êtes-vous sûr de vouloir quitter la session ?',
                'Oui',
                'Non'
            );

            if (confirm === 'Oui') {
                await leaveSession(sessionState.currentUser.id);
                vscode.window.showInformationMessage('Vous avez quitté la session');
            }
        }),

        vscode.commands.registerCommand(Commands.StopSession, async () => {
            if (!sessionState.currentSession) {
                vscode.window.showWarningMessage('Aucune session active');
                return;
            }

            if (sessionState.currentSession.hostId !== sessionState.currentUser?.id) {
                vscode.window.showWarningMessage('Seul l\'hôte peut arrêter la session');
                return;
            }

            const confirm = await vscode.window.showWarningMessage(
                'Êtes-vous sûr de vouloir arrêter la session pour tous les participants ?',
                'Oui',
                'Non'
            );

            if (confirm === 'Oui') {
                await endSession(sessionState.currentSession.id);
                cleanupSession();
                vscode.window.showInformationMessage('Session terminée');
            }
        }),

        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor && sessionState.isActive) {
                documentManager.trackDocument(editor);
            }
        }),

        vscode.workspace.onDidChangeTextDocument(updateActivity),
        vscode.window.onDidChangeTextEditorSelection(updateActivity),
        vscode.window.onDidChangeActiveTextEditor(updateActivity)
    );

    updateContext();
}

export function deactivate() {
    stopActivityMonitoring();
    cleanupSession();
    documentManager.dispose();
    console.log('Extension Coding Vibe désactivée');
}