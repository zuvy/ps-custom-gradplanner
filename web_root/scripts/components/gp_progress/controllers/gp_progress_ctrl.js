'use strict';
define(function(require) {
    var module = require('components/gp_progress/module');

    module.controller('gpProgressCtrl', ['$scope', '$http', function($scope, $http) {

        $scope.loading = true;
        $scope.error = null;
        $scope.gradPlans = [];
        $scope.expandedPlans = {};

        var studentId = document.getElementById('tps-curstudid').value;

        // sectionId → {termName, yearName}, emitted by the tlist_sql block in ps_gp_progress.html.
        // Used to fill in the blank year/term the API returns for enrollment credits.
        var sectionTerms = {};
        // courseNumber + year → every term that course is scheduled in, in date order.
        var courseTerms = {};
        (function() {
            var el = document.getElementById('tps-gp-section-terms');
            if (!el) {
                return;
            }
            try {
                (JSON.parse(el.textContent || el.innerText) || []).forEach(function(row) {
                    if (!row || !row.sectionId) {
                        return;
                    }
                    sectionTerms[row.sectionId] = row;
                    var key = row.courseNumber + '|' + row.yearName;
                    courseTerms[key] = courseTerms[key] || [];
                    if (courseTerms[key].indexOf(row.termName) === -1) {
                        courseTerms[key].push(row.termName);
                    }
                });
            } catch (e) {
                console.warn('tps_gp_progress: could not parse section term map', e);
            }
        })();

        function decorateCredit(c) {
            var term = sectionTerms[c.sectionId] || {};
            var termName = c.termName || term.termName || '';
            // One enrollment credit covers the whole course, so when a year-long course is split
            // into semester sections the row spans every segment — name them all, not just the
            // section this credit happens to point at.
            if (!c.termName && term.segments > 1) {
                termName = (courseTerms[term.courseNumber + '|' + term.yearName] || [termName]).join(', ');
            }
            return angular.extend({}, c, {
                statusKey: creditTypeToStatusKey(c.creditType),
                yearName:  c.yearName || term.yearName || '',
                termName:  termName
            });
        }

        function creditTypeToStatusKey(creditType) {
            switch (creditType) {
                case 'storedgrade':
                    return 1;
                case 'waiver':
                    return 2;
                case 'enrollment':
                    return 3;
                case 'planned':
                case 'request':
                    return 4;
                default:
                    return 1;
            }
        }

        function processNode(node, creditMap) {
            var gd = node.groupDetail || {};
            var earned   = gd.creditsStored   || 0;
            var enrolled = gd.creditsEnrolled || 0;
            var planned  = (gd.creditsPlanned || 0) + (gd.creditsRequested || 0);
            var waived   = gd.creditsWaived   || 0;
            var capacity = gd.effectiveCreditCapacity || 0;
            var processedChildren = (node.children || []).map(function(c) {
                return processNode(c, creditMap);
            });

            var statusText = '';
            if (node.type === 3) {
                var passedIds = (gd.passedScoreIds || '').split(',').filter(Boolean);
                var totalIds  = (gd.testScoreIds   || '').split(',').filter(Boolean);
                statusText = passedIds.length + ' of ' + totalIds.length + ' Required Tests Taken';
            } else if (processedChildren.length > 0 && node.type === 2) {
                var completed = processedChildren.filter(function(c) {
                    var cgd = c.groupDetail || {};
                    return (cgd.creditsStored || 0) >= (cgd.effectiveCreditCapacity || 1);
                }).length;
                statusText = completed + ' of ' + processedChildren.length + ' Requirements';
            } else {
                statusText = earned + ' of ' + capacity + ' Credits';
            }

            var progressPct = capacity > 0 ? Math.min(100, earned / capacity * 100) : 0;
            var enrolledPct = capacity > 0 ? Math.min(100 - progressPct, enrolled / capacity * 100) : 0;
            var usedSoFar   = progressPct + enrolledPct;
            var plannedPct  = capacity > 0 ? Math.min(100 - usedSoFar, planned / capacity * 100) : 0;
            var waivedPct   = capacity > 0 ? Math.min(100 - usedSoFar - plannedPct, waived / capacity * 100) : 0;

            // earnedCreditSourceIds is populated from StudentPlanNode.getAppliedCreditSourceIds(),
            // which is every credit applied to the node — enrolled, planned, requested and waived
            // included. Building rows from the other three lists as well double-counts them, so
            // build once from the applied list and partition by creditType.
            var appliedIds = (gd.earnedCreditSourceIds || '').split(',').filter(Boolean).map(Number);

            var allCredits = appliedIds.map(function(id) { return creditMap[id]; })
                                       .filter(Boolean)
                                       .map(decorateCredit);

            function byStatus(key) {
                return allCredits.filter(function(c) { return c.statusKey === key; });
            }
            var earnedCredits   = byStatus(1);
            var waivedCredits   = byStatus(2);
            var enrolledCredits = byStatus(3);
            var plannedCredits  = byStatus(4);

            return {
                id: node.id,
                name: node.name,
                type: node.type,
                groupDetail: node.groupDetail,
                children: processedChildren,
                statusText: statusText,
                progressPct: progressPct,
                enrolledPct: enrolledPct,
                plannedPct:  plannedPct,
                waivedPct:   waivedPct,
                earnedCredits:   earnedCredits,
                enrolledCredits: enrolledCredits,
                plannedCredits:  plannedCredits,
                waivedCredits:   waivedCredits,
                allCredits:      allCredits,
                _expanded: false
            };
        }

        function processGradPlan(plan) {
            var creditMap = {};
            (plan.creditDetails || []).forEach(function(c) {
                creditMap[c.sourceId] = c;
            });

            var processedChildren = (plan.root && plan.root.children || []).map(function(node) {
                return processNode(node, creditMap);
            });

            var totalEarned = 0, totalEnrolled = 0, totalCapacity = 0, totalPlanned = 0;
            processedChildren.forEach(function(node) {
                if (node.type !== 3 && node.groupDetail) {
                    totalEarned   += node.groupDetail.creditsStored   || 0;
                    totalEnrolled += node.groupDetail.creditsEnrolled || 0;
                    totalCapacity += node.groupDetail.effectiveCreditCapacity || 0;
                    totalPlanned  += (node.groupDetail.creditsPlanned || 0) + (node.groupDetail.creditsRequested || 0);
                }
            });

            var testNodes = processedChildren.filter(function(n) { return n.type === 3; });
            var totalTests = testNodes.length;
            var testsPassed = testNodes.filter(function(n) {
                return n.groupDetail && (n.groupDetail.passedScoreIds || '').split(',').filter(Boolean).length > 0;
            }).length;

            var overallPct  = totalCapacity > 0 ? Math.min(100, totalEarned / totalCapacity * 100) : 0;
            var enrolledPct = totalCapacity > 0 ? Math.min(100 - overallPct, totalEnrolled / totalCapacity * 100) : 0;
            var plannedPct  = totalCapacity > 0 ? Math.min(100 - overallPct - enrolledPct, totalPlanned / totalCapacity * 100) : 0;

            console.log('processed plan', plan.gradPlan && plan.gradPlan.id, processedChildren);
            return {
                gradPlan: plan.gradPlan,
                gradPlanVersion: plan.gradPlanVersion,
                gpaNode: plan.gpaNode,
                gradeNode: plan.gradeNode,
                actualGPA: plan.actualGPA,
                unusedCreditDetails: (plan.unusedCreditDetails || []).map(decorateCredit),
                root: { children: processedChildren },
                _summary: {
                    totalCapacity:  totalCapacity,
                    totalEarned:    totalEarned,
                    totalEnrolled:  totalEnrolled,
                    totalPlanned:   totalPlanned,
                    totalRemaining: Math.max(0, totalCapacity - totalEarned - totalEnrolled),
                    overallPct:     overallPct,
                    enrolledPct:    enrolledPct,
                    plannedPct:     plannedPct,
                    totalTests:     totalTests,
                    testsPassed:    testsPassed
                },
                _allExpanded: false,
                _unusedExpanded: false
            };
        }

        $scope.toggleUnused = function(plan) {
            plan._unusedExpanded = !plan._unusedExpanded;
        };

        $scope.togglePlan = function(plan) {
            var id = plan.gradPlan.id;
            $scope.expandedPlans[id] = !$scope.expandedPlans[id];
        };

        $scope.toggleNode = function(node) {
            node._expanded = !node._expanded;
        };

        $scope.toggleAllNodes = function(plan) {
            plan._allExpanded = !plan._allExpanded;
            function setExpanded(nodes, val) {
                nodes.forEach(function(n) {
                    n._expanded = val;
                    if (n.children && n.children.length) {
                        setExpanded(n.children, val);
                    }
                });
            }
            setExpanded(plan.root.children, plan._allExpanded);
        };

        if (!studentId) {
            $scope.loading = false;
            $scope.error = 'Student ID not found.';
            return;
        }

        $http.get('/ws/gradplanner/progress/' + studentId).then(function(response) {
            var data = response.data;
            console.log('raw data', data);
            if (!data || !data.length) {
                $scope.gradPlans = [];
            } else {
                $scope.gradPlans = data.map(processGradPlan);
                console.log('gradPlans', $scope.gradPlans);
                if ($scope.gradPlans.length > 0) {
                    $scope.expandedPlans[$scope.gradPlans[0].gradPlan.id] = true;
                }
            }
            $scope.loading = false;
        }, function(err) {
            $scope.loading = false;
            $scope.error = 'Failed to load graduation plan data. Please refresh the page.';
        });

    }]);
});
