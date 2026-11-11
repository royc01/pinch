<template>
  <div
    class="goal-item"
    :class="{ active: goal.id === activeGoalId, 'is-hidden': goal.hidden === true, 'is-subgoal': !!goal.parentGoalId }"
    :data-goal-id="goal.id"
    role="button"
    tabindex="0"
    :aria-pressed="goal.id === activeGoalId"
    @click.stop="handleCardClick"
    @keydown.enter.self.stop.prevent="emit('select', goal.id)"
    @keydown.space.self.stop.prevent="emit('select', goal.id)"
  >
    <div class="goal-item-content">
      <slot :goal="goal" />
    </div>
    <div v-if="subgoals.length" class="goal-subgoal-list">
      <GoalManagerCard
        v-for="child in subgoals"
        :key="child.id"
        :goal="child"
        :active-goal-id="activeGoalId"
        @select="emit('select', $event)"
      >
        <template #default="{ goal: childGoal }">
          <slot :goal="childGoal" />
        </template>
      </GoalManagerCard>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Goal } from '@/goalRepository';

const props = withDefaults(defineProps<{
  goal: Goal;
  subgoals?: Goal[];
  activeGoalId: string;
}>(), { subgoals: () => [] });

const emit = defineEmits<{ select: [goalId: string] }>();
defineSlots<{ default(props: { goal: Goal }): any }>();

function handleCardClick(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const control = target.closest('button, input, textarea, select, a, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="checkbox"], [role="switch"], [role="textbox"], [role="combobox"], [role="slider"], [role="spinbutton"]');
  if (control && control !== event.currentTarget) return;
  emit('select', props.goal.id);
}
</script>

<style scoped>
.goal-item {
  width: 100%;
  padding: 8px;
  border: none;
  border-radius: 10px;
  background: var(--b3-theme-background);
  text-align: left;
  box-sizing: border-box;
  cursor: pointer;
}

.goal-item.is-subgoal {
  border: 1px solid var(--b3-border-color);
  background: var(--b3-list-hover);
}

.goal-item:hover {
  box-shadow: var(--pinch-shadow);
}

.goal-item.active {
  outline: 2px solid color-mix(in srgb, var(--b3-theme-on-background) 45%, transparent);
  outline-offset: -2px;
  box-shadow: var(--pinch-shadow);
}

.goal-item-content {
  min-width: 0;
}

.goal-item:focus-visible {
  outline: 2px solid var(--b3-theme-primary);
  outline-offset: 2px;
}

.goal-item.is-hidden {
  opacity: .72;
}

.goal-subgoal-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
</style>
