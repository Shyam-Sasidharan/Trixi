import 'package:flutter/material.dart';

class CreateRoomScreen extends StatefulWidget {
  final void Function(Map<String, dynamic> payload)? onCreateRoom;

  const CreateRoomScreen({
    Key? key,
    this.onCreateRoom,
  }) : super(key: key);

  @override
  State<CreateRoomScreen> createState() => _CreateRoomScreenState();
}

class _CreateRoomScreenState extends State<CreateRoomScreen> {
  final TextEditingController _nameController = TextEditingController(text: 'Trix Room');
  final TextEditingController _passwordController = TextEditingController();

  String _gameMode = 'SOLO'; // 'SOLO' | 'TEAM'
  String _kingdomType = 'FREE_MERCY'; // 'FREE_MERCY' | 'CRAZY_COMPLEX'
  int _turnTime = 20; // 10, 20, 30
  bool _isPrivate = false;
  bool _allowBots = true;

  @override
  void dispose() {
    _nameController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  void _submit() {
    final payload = <String, dynamic>{
      'name': _nameController.text.trim().isEmpty ? 'Trix Room' : _nameController.text.trim(),
      'gameMode': _gameMode,
      'kingdomType': _kingdomType,
      'turnTime': _turnTime,
      'isPrivate': _isPrivate,
      'allowBots': _allowBots,
      if (_isPrivate && _passwordController.text.trim().isNotEmpty)
        'password': _passwordController.text.trim(),
    };
    widget.onCreateRoom?.call(payload);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF0F172A),
      appBar: AppBar(
        backgroundColor: const Color(0xFF1E293B),
        title: const Text('Create Game Room', style: TextStyle(fontWeight: FontWeight.bold)),
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 640),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  TextField(
                    controller: _nameController,
                    style: const TextStyle(color: Colors.white),
                    decoration: InputDecoration(
                      labelText: 'Room Name',
                      labelStyle: const TextStyle(color: Colors.white70),
                      filled: true,
                      fillColor: const Color(0xFF1E293B),
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                    ),
                  ),
                  const SizedBox(height: 16),

                  // 1. Game Mode Selector (Solo vs Team)
                  const Text(
                    'Game Mode',
                    style: TextStyle(color: Colors.amberAccent, fontWeight: FontWeight.bold, fontSize: 14),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        child: _SelectorCard(
                          key: const Key('game_mode_solo'),
                          title: 'Solo',
                          subtitle: 'Free-for-all (4 players)',
                          icon: Icons.person,
                          selected: _gameMode == 'SOLO',
                          onTap: () => setState(() => _gameMode = 'SOLO'),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: _SelectorCard(
                          key: const Key('game_mode_team'),
                          title: 'Team',
                          subtitle: 'P1+P3 vs P2+P4',
                          icon: Icons.groups,
                          selected: _gameMode == 'TEAM',
                          onTap: () => setState(() => _gameMode = 'TEAM'),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),

                  // 2. Kingdom Mode Selector (Free Mercy vs Crazy Complex)
                  const Text(
                    'Kingdom Mode',
                    style: TextStyle(color: Colors.amberAccent, fontWeight: FontWeight.bold, fontSize: 14),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        child: _SelectorCard(
                          key: const Key('kingdom_mode_free_mercy'),
                          title: 'Free Mercy',
                          subtitle: 'Pick 1–4 negatives or Trix',
                          icon: Icons.style,
                          selected: _kingdomType == 'FREE_MERCY',
                          onTap: () => setState(() => _kingdomType = 'FREE_MERCY'),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: _SelectorCard(
                          key: const Key('kingdom_mode_crazy_complex'),
                          title: 'Crazy Complex',
                          subtitle: 'All 4 negatives combined or Trix',
                          icon: Icons.local_fire_department,
                          selected: _kingdomType == 'CRAZY_COMPLEX',
                          onTap: () => setState(() => _kingdomType = 'CRAZY_COMPLEX'),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),

                  // 3. Turn Timer & Privacy Settings
                  const Text(
                    'Turn Timer',
                    style: TextStyle(color: Colors.amberAccent, fontWeight: FontWeight.bold, fontSize: 14),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [10, 20, 30].map((sec) {
                      final isSelected = _turnTime == sec;
                      return Padding(
                        padding: const EdgeInsets.only(right: 10),
                        child: ChoiceChip(
                          label: Text('${sec}s'),
                          selected: isSelected,
                          selectedColor: Colors.amber,
                          backgroundColor: const Color(0xFF1E293B),
                          labelStyle: TextStyle(
                            color: isSelected ? Colors.black : Colors.white,
                            fontWeight: FontWeight.bold,
                          ),
                          onSelected: (_) => setState(() => _turnTime = sec),
                        ),
                      );
                    }).toList(),
                  ),
                  const SizedBox(height: 12),

                  SwitchListTile(
                    title: const Text('Private Room', style: TextStyle(color: Colors.white)),
                    subtitle: const Text('Require 6-char room code / password to join', style: TextStyle(color: Colors.white54, fontSize: 12)),
                    value: _isPrivate,
                    activeColor: Colors.amber,
                    onChanged: (val) => setState(() {
                      _isPrivate = val;
                      if (val) _allowBots = false;
                    }),
                  ),

                  if (_isPrivate)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: TextField(
                        controller: _passwordController,
                        obscureText: true,
                        style: const TextStyle(color: Colors.white),
                        decoration: InputDecoration(
                          labelText: 'Room Password (Optional)',
                          labelStyle: const TextStyle(color: Colors.white70),
                          filled: true,
                          fillColor: const Color(0xFF1E293B),
                          border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
                        ),
                      ),
                    ),

                  SwitchListTile(
                    title: const Text('Allow AI Bots', style: TextStyle(color: Colors.white)),
                    subtitle: const Text('Automatically fill empty seats after 6s', style: TextStyle(color: Colors.white54, fontSize: 12)),
                    value: _allowBots,
                    activeColor: Colors.amber,
                    onChanged: (val) => setState(() => _allowBots = val),
                  ),

                  const SizedBox(height: 20),
                  ElevatedButton(
                    key: const Key('create_room_submit_btn'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: Colors.amber,
                      foregroundColor: Colors.black,
                      padding: const EdgeInsets.symmetric(vertical: 14),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                    ),
                    onPressed: _submit,
                    child: const Text(
                      'Create Room',
                      style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SelectorCard extends StatelessWidget {
  final String title;
  final String subtitle;
  final IconData icon;
  final bool selected;
  final VoidCallback onTap;

  const _SelectorCard({
    Key? key,
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.selected,
    required this.onTap,
  }) : super(key: key);

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 150),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: selected ? Colors.amber.withOpacity(0.18) : const Color(0xFF1E293B),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: selected ? Colors.amber : Colors.white24,
            width: selected ? 2.2 : 1.0,
          ),
        ),
        child: Row(
          children: [
            Icon(icon, color: selected ? Colors.amber : Colors.white70, size: 22),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: TextStyle(
                      color: selected ? Colors.amberAccent : Colors.white,
                      fontWeight: FontWeight.bold,
                      fontSize: 14,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    subtitle,
                    style: const TextStyle(color: Colors.white60, fontSize: 11),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
            if (selected)
              const Icon(Icons.check_circle, color: Colors.amber, size: 18),
          ],
        ),
      ),
    );
  }
}
