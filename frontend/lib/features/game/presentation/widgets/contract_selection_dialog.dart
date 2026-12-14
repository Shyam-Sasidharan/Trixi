import 'package:flutter/material.dart';

class ContractSelectionDialog extends StatefulWidget {
  final String kingdomType; // 'FREE_MERCY' | 'CRAZY_COMPLEX'
  final List<String> consumedContracts;
  final int remainingSeconds;
  final void Function(List<String> contracts)? onSelectContracts;

  const ContractSelectionDialog({
    Key? key,
    required this.kingdomType,
    this.consumedContracts = const [],
    this.remainingSeconds = 15,
    this.onSelectContracts,
  }) : super(key: key);

  @override
  State<ContractSelectionDialog> createState() => _ContractSelectionDialogState();
}

class _ContractSelectionDialogState extends State<ContractSelectionDialog> {
  static const List<String> _negativeContracts = [
    'QUEENS',
    'KING_OF_HEARTS',
    'DIAMONDS',
    'HANDS',
  ];

  final Set<String> _selected = {};

  String _labelFor(String contract) {
    switch (contract) {
      case 'QUEENS':
        return 'Queens (-25)';
      case 'KING_OF_HEARTS':
        return 'King of ♥ (-75)';
      case 'DIAMONDS':
        return 'Diamonds (-10)';
      case 'HANDS':
        return 'Hands (-15)';
      case 'TRIX':
        return 'Trix (+200)';
      default:
        return contract;
    }
  }

  void _toggleContract(String contract) {
    if (widget.consumedContracts.contains(contract)) return;
    setState(() {
      if (contract == 'TRIX') {
        _selected
          ..clear()
          ..add('TRIX');
      } else {
        _selected.remove('TRIX');
        if (_selected.contains(contract)) {
          _selected.remove(contract);
        } else {
          _selected.add(contract);
        }
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final isCrazyComplex = widget.kingdomType == 'CRAZY_COMPLEX';
    final availableNegatives = _negativeContracts
        .where((c) => !widget.consumedContracts.contains(c))
        .toList();
    final canSelectComplex = _negativeContracts.every(
      (c) => !widget.consumedContracts.contains(c),
    );
    final canSelectTrix = !widget.consumedContracts.contains('TRIX');

    return Material(
      color: Colors.transparent,
      child: Container(
        key: const Key('contract_selection_dialog'),
        constraints: const BoxConstraints(maxWidth: 460),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: BoxDecoration(
          color: const Color(0xFF1E293B).withOpacity(0.92),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: Colors.amberAccent, width: 1.8),
          boxShadow: const [
            BoxShadow(color: Colors.black54, blurRadius: 12, offset: Offset(0, 4)),
          ],
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text(
                  'Choose Contract (Your Hand Remains Visible Below)',
                  style: TextStyle(
                    color: Colors.white,
                    fontWeight: FontWeight.bold,
                    fontSize: 13,
                  ),
                ),
                if (widget.remainingSeconds > 0)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                    decoration: BoxDecoration(
                      color: Colors.redAccent,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      '${widget.remainingSeconds}s',
                      style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.bold),
                    ),
                  ),
              ],
            ),
            const SizedBox(height: 8),
            if (isCrazyComplex)
              Wrap(
                spacing: 10,
                runSpacing: 8,
                alignment: WrapAlignment.center,
                children: [
                  ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: canSelectComplex ? Colors.deepOrange.shade700 : Colors.grey.shade800,
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    ),
                    onPressed: canSelectComplex
                        ? () => widget.onSelectContracts?.call([..._negativeContracts])
                        : null,
                    child: const Text(
                      'Complex (All 4 Negatives)',
                      style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold, fontSize: 12),
                    ),
                  ),
                  ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: canSelectTrix ? Colors.teal.shade700 : Colors.grey.shade800,
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    ),
                    onPressed: canSelectTrix
                        ? () => widget.onSelectContracts?.call(const ['TRIX'])
                        : null,
                    child: const Text(
                      'Trix (+200)',
                      style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold, fontSize: 12),
                    ),
                  ),
                ],
              )
            else ...[
              Wrap(
                spacing: 6,
                runSpacing: 6,
                alignment: WrapAlignment.center,
                children: [
                  ...availableNegatives.map((c) {
                    final isSelected = _selected.contains(c);
                    return FilterChip(
                      label: Text(_labelFor(c), style: const TextStyle(fontSize: 11)),
                      selected: isSelected,
                      selectedColor: Colors.amber,
                      backgroundColor: const Color(0xFF0F172A),
                      labelStyle: TextStyle(
                        color: isSelected ? Colors.black : Colors.white,
                        fontWeight: FontWeight.bold,
                      ),
                      onSelected: (_) => _toggleContract(c),
                    );
                  }),
                  if (canSelectTrix)
                    FilterChip(
                      label: Text(_labelFor('TRIX'), style: const TextStyle(fontSize: 11)),
                      selected: _selected.contains('TRIX'),
                      selectedColor: Colors.tealAccent,
                      backgroundColor: const Color(0xFF0F172A),
                      labelStyle: TextStyle(
                        color: _selected.contains('TRIX') ? Colors.black : Colors.white,
                        fontWeight: FontWeight.bold,
                      ),
                      onSelected: (_) => _toggleContract('TRIX'),
                    ),
                ],
              ),
              const SizedBox(height: 8),
              ElevatedButton(
                key: const Key('confirm_contract_btn'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: Colors.amber,
                  foregroundColor: Colors.black,
                  padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 8),
                ),
                onPressed: _selected.isEmpty
                    ? null
                    : () => widget.onSelectContracts?.call(_selected.toList()),
                child: const Text('Confirm Contract', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12)),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
