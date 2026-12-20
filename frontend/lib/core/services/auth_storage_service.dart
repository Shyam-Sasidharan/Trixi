class AuthSession {
  final String accessToken;
  final String refreshToken;
  final Map<String, dynamic> user;

  const AuthSession({
    required this.accessToken,
    required this.refreshToken,
    required this.user,
  });
}

/// Manages the active JWT tokens & user profile for HTTP & Socket.IO authentication.
class AuthStorageService {
  static AuthSession? _currentSession;

  Future<void> saveTokens({
    required String accessToken,
    required String refreshToken,
    required Map<String, dynamic> user,
  }) async {
    _currentSession = AuthSession(
      accessToken: accessToken,
      refreshToken: refreshToken,
      user: user,
    );
  }

  AuthSession? get currentSession => _currentSession;
  String? get accessToken => _currentSession?.accessToken;
  String? get refreshToken => _currentSession?.refreshToken;

  Future<void> clear() async {
    _currentSession = null;
  }
}
