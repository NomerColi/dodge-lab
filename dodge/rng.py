"""Small seeded random number generator (mulberry32).

The same algorithm is written in TypeScript for the web game, so the Python
training simulator and the browser game produce the same random games from
the same seed.
"""
import math


class Rng:
    def __init__(self, seed):
        self.state = seed & 0xFFFFFFFF

    def random(self):
        # mulberry32: returns a float in [0, 1)
        self.state = (self.state + 0x6D2B79F5) & 0xFFFFFFFF
        t = self.state
        t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        t &= 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    def uniform(self, low, high):
        return low + (high - low) * self.random()

    def randint(self, low, high):
        # integer in [low, high] (both ends included)
        return low + int(self.random() * (high - low + 1))

    def normal(self, mean=0.0, std=1.0):
        # Box-Muller transform
        u1 = max(self.random(), 1e-12)
        u2 = self.random()
        return mean + std * math.sqrt(-2.0 * math.log(u1)) * math.cos(2.0 * math.pi * u2)
