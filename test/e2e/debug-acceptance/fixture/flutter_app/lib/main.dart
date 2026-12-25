import 'package:flutter/material.dart';

int addTax(int cents) => cents + cents ~/ 10;

int discount(int cents) => cents - 50;

int total(int a, int b) {
  final subtotal = a + b;
  return discount(addTax(subtotal));
}

void main() {
  final cents = total(1000, 500);
  runApp(ShopApp(cents: cents));
}

class ShopApp extends StatelessWidget {
  const ShopApp({super.key, required this.cents});

  final int cents;

  @override
  Widget build(BuildContext context) {
    final label = 'Total: $cents';
    return MaterialApp(home: Scaffold(body: Center(child: Text(label))));
  }
}
