export const studentRoutes = [
  {
    path: "/student",
    name: "StudentList",
    component: () => import("@/views/student/StudentListView.vue"),
    meta: { requiresAuth: true },
  },
  {
    path: "/student/add",
    name: "AddStudent",
    component: () => import("@/views/student/NewStudentView.vue"),
    meta: { requiresAuth: true },
  },
  {
    path: "/student/re-enrollment",
    name: "ReEnrollment",
    component: () => import("@/views/student/ReEnrollmentView.vue"),
    meta: { requiresAuth: true },
  },
  {
    path: "/student/update/:id",
    name: "UpdateStudent",
    component: () => import("@/views/student/UpdateStudentView.vue"),
    meta: { requiresAuth: true },
  },
  {
    path: "/student/:id",
    name: "StudentDetails",
    component: () => import("@/views/student/StudentDetailsView.vue"),
    meta: { requiresAuth: true },
  },
];
