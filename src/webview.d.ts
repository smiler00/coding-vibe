// Déclaration des types pour le code du WebView
declare const acquireVsCodeApi: () => any;
declare const window: Window & {
    socketId?: string;
};

declare namespace JSX {
    interface IntrinsicElements {
        div: any;
        span: any;
        button: any;
        input: any;
        form: any;
        // Ajoutez d'autres éléments HTML au besoin
    }
}

interface Participant {
    id: string;
    username: string;
}

interface AppState {
    isConnected: boolean;
    sessionId: string;
    participants: Participant[];
    username: string;
}
