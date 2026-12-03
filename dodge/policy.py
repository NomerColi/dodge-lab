"""Network for the PPO agent.

Each projectile goes through the same small MLP (an "entity encoder", as in
OpenAI Five). The encoded projectiles are combined with max pooling and mean
pooling, so the network works with any number of projectiles and the order
of the slots doesn't matter. Empty slots are masked out.
"""
import torch
import torch.nn as nn
from stable_baselines3.common.torch_layers import BaseFeaturesExtractor

from .env import SELF_DIM, ATTACK_DIM, MAX_ATTACKS


class DodgeExtractor(BaseFeaturesExtractor):
    def __init__(self, observation_space, entity_dim=64, self_dim=64):
        super().__init__(observation_space, features_dim=self_dim + 2 * entity_dim)
        self.entity_mlp = nn.Sequential(
            nn.Linear(ATTACK_DIM, entity_dim), nn.ReLU(),
            nn.Linear(entity_dim, entity_dim), nn.ReLU(),
        )
        self.self_mlp = nn.Sequential(nn.Linear(SELF_DIM, self_dim), nn.ReLU())

    def forward(self, obs):
        own = obs[:, :SELF_DIM]
        ents = obs[:, SELF_DIM:].reshape(-1, MAX_ATTACKS, ATTACK_DIM)
        mask = ents[:, :, :1]                                  # 1 = slot used
        enc = self.entity_mlp(ents) * mask                     # (batch, 16, 64)
        # max pooling: empty slots get a very negative value so they never win
        maxed = (enc - (1 - mask) * 1e4).max(dim=1).values
        any_used = (mask.sum(dim=1) > 0).float()
        maxed = maxed * any_used                               # all empty -> zeros
        mean = enc.sum(dim=1) / mask.sum(dim=1).clamp(min=1.0)
        return torch.cat([self.self_mlp(own), maxed, mean], dim=1)
