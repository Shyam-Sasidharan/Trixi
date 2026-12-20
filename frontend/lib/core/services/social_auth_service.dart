import 'dart:convert';
import 'package:flutter_facebook_auth/flutter_facebook_auth.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:http/http.dart' as http;
import 'auth_storage_service.dart';

class SocialAuthCancelledException implements Exception {
  final String provider;
  const SocialAuthCancelledException(this.provider);
}

class SocialAuthResult {
  final String accessToken;
  final String refreshToken;
  final Map<String, dynamic> user;

  const SocialAuthResult({
    required this.accessToken,
    required this.refreshToken,
    required this.user,
  });
}

class SocialAuthService {
  final String baseUrl;
  final String googleWebClientId;
  final AuthStorageService authStorage;
  final http.Client httpClient;

  SocialAuthService({
    required this.baseUrl,
    required this.googleWebClientId,
    required this.authStorage,
    http.Client? httpClient,
  }) : httpClient = httpClient ?? http.Client();

  /// Stage 1: Sign in with Google and verify ID token on `POST /auth/google`.
  Future<SocialAuthResult> signInWithGoogle() async {
    final googleSignIn = GoogleSignIn(
      serverClientId: googleWebClientId,
      scopes: const ['email', 'profile'],
    );

    final account = await googleSignIn.signIn();
    if (account == null) {
      // User dismissed the Google sign-in sheet; handle gracefully
      throw const SocialAuthCancelledException('GOOGLE');
    }

    final auth = await account.authentication;
    final idToken = auth.idToken;
    if (idToken == null || idToken.isEmpty) {
      throw Exception('Failed to retrieve Google ID token');
    }

    return _exchangeToken(
      endpoint: '/auth/google',
      body: {'idToken': idToken},
    );
  }

  /// Stage 2: Sign in with Facebook and verify access token on `POST /auth/facebook`.
  Future<SocialAuthResult> signInWithFacebook() async {
    final result = await FacebookAuth.instance.login(
      permissions: const ['email', 'public_profile'],
    );

    if (result.status == LoginStatus.cancelled) {
      throw const SocialAuthCancelledException('FACEBOOK');
    }

    if (result.status != LoginStatus.success || result.accessToken == null) {
      throw Exception(result.message ?? 'Facebook login failed');
    }

    return _exchangeToken(
      endpoint: '/auth/facebook',
      body: {'accessToken': result.accessToken!.tokenString},
    );
  }

  Future<SocialAuthResult> _exchangeToken({
    required String endpoint,
    required Map<String, dynamic> body,
  }) async {
    final response = await httpClient.post(
      Uri.parse('$baseUrl$endpoint'),
      headers: const {'Content-Type': 'application/json'},
      body: jsonEncode(body),
    );

    final decoded = jsonDecode(response.body) as Map<String, dynamic>;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception(decoded['message'] ?? 'Authentication failed (${response.statusCode})');
    }

    final tokens = decoded['tokens'] as Map<String, dynamic>? ?? {};
    final accessToken = (decoded['accessToken'] ?? tokens['accessToken']) as String? ?? '';
    final refreshToken = (decoded['refreshToken'] ?? tokens['refreshToken']) as String? ?? '';
    final user = decoded['user'] as Map<String, dynamic>? ?? {};

    await authStorage.saveTokens(
      accessToken: accessToken,
      refreshToken: refreshToken,
      user: user,
    );

    return SocialAuthResult(
      accessToken: accessToken,
      refreshToken: refreshToken,
      user: user,
    );
  }
}
